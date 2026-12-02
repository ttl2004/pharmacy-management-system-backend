import type { Prisma } from '@prisma/client';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorCode } from 'src/common/types/error-code';
import { AuthRole } from 'src/common/types/common.enum';
import { CUSTOMER_AUDIT_ENTITY } from 'src/modules/feature-customer/core/customer.constants';
import { insertHealthRecord, recordConsentIfNeeded } from 'src/modules/feature-customer/health-record/health-record-write';
import { permissionError } from 'src/modules/feature-auth/permission/permission.error';
import type { PermissionService } from 'src/modules/feature-auth/permission/permission.service';
import type { AuditEntry } from 'src/providers/audit-log/audit-log.types';
import type { OrderHealthRecordRequest } from './dtos/order-health.request';

const HEALTH_CREATE_PERMISSION = 'health-record:create';

/** Khai bệnh sử trong đơn cần quyền `health-record:create` (SUPER_ADMIN luôn có). Kiểm trước khi mở transaction. */
export async function assertCanDeclareHealth(permissions: PermissionService, actor: RequestActor): Promise<void> {
  if (actor.user.role === AuthRole.SUPER_ADMIN) return;
  if ((await permissions.getGrantedCodes(actor.user.role)).has(HEALTH_CREATE_PERMISSION)) return;
  throw permissionError(ErrorCode.PERMISSION_DENIED, 'Không có quyền khai bệnh sử');
}

/**
 * Lưu các bản bệnh sử khai kèm đơn, TRONG transaction tạo đơn. Chỉ gọi khi `records` không rỗng.
 * - Đơn có khách: dùng chung quy tắc đồng ý với API khai riêng (`recordConsentIfNeeded`).
 * - Đơn khách lẻ (`customerId = null`): bắt buộc `consent === true`; khi gắn SĐT sau này bản ghi mới chuyển về khách.
 * Trả các dòng nhật ký `HEALTH_RECORD.CREATED` (một dòng mỗi bản, không có nội dung/nhãn) để người gọi ghi cùng transaction.
 */
export async function saveOrderHealthRecords(
  tx: Prisma.TransactionClient,
  input: {
    orderId: string;
    branchId: string;
    customerId: string | null;
    records: readonly OrderHealthRecordRequest[];
    consent: boolean | undefined;
    actor: RequestActor;
  },
): Promise<AuditEntry[]> {
  const { actor } = input;
  let consentRecorded = await recordConsentIfNeeded(tx, input.customerId, input.consent, actor);
  const entries: AuditEntry[] = [];
  for (const record of input.records) {
    const { id } = await insertHealthRecord(tx, {
      customerId: input.customerId,
      orderId: input.orderId,
      branchId: input.branchId,
      forWhom: record.forWhom,
      content: record.content,
      createdBy: actor.user.userId,
    });
    entries.push({
      event: 'HEALTH_RECORD.CREATED',
      entityType: CUSTOMER_AUDIT_ENTITY.HEALTH_RECORD,
      entityId: id,
      branchIds: [input.branchId],
      metadata: { via: 'ORDER', orderId: input.orderId, consentRecorded },
    });
    // Đồng ý mới chỉ được ghi ở lần đầu của đơn này.
    consentRecorded = false;
  }
  return entries;
}
