import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { type BranchScope, resolveBranchScope } from '../../feature-auth/permission/branch-scope';
import { resolveWriteBranch } from '../../feature-inventory/core/inventory-scope';
import { linkCustomerToBranch } from '../core/customer-branch-link';
import { runCustomerTransaction } from '../core/customer-transaction';
import { CUSTOMER_AUDIT_ENTITY } from '../core/customer.constants';
import { CustomerRepository } from '../customer/repositories/customer.repository';
import { type HealthRecordDto, toHealthRecordDto, toInvalidatedHealthRecordDto } from './dtos/health-record.response';
import { assertCanViewHealth } from './health-record-access';
import { mergeForWhomLabels } from './health-record-labels';
import { insertHealthRecord, recordConsentIfNeeded } from './health-record-write';
import { HealthRecordRepository } from './repositories/health-record.repository';

/** Chi nhánh ghi vào nhật ký: nhân viên chi nhánh -> chi nhánh mình; toàn chuỗi -> `[]`. */
const auditBranches = (scope: BranchScope): string[] => (scope.kind === 'BRANCH' ? [scope.branchId] : []);

const recordNotFound = () =>
  new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Bản bệnh sử không tồn tại' });

/**
 * Bệnh sử theo khách. Mọi lần xem, khai, đánh dấu đều ghi nhật ký CÙNG transaction với thao tác. Nhật ký không bao giờ
 * chứa nội dung bệnh sử, nhãn "Mua cho" hay tên khách (chỉ id, mã khách và cách truy cập).
 */
@Injectable()
export class HealthRecordService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly records: HealthRecordRepository,
    private readonly customers: CustomerRepository,
    private readonly audit: AuditLogService,
  ) {}

  /** Mọi bản của khách, mới nhất trước. Mỗi lần mở đều ghi `HEALTH_RECORD.VIEWED` (kèm cách truy cập). */
  list(customerId: string, lookupPhone: string | undefined, actor: RequestActor): Promise<HealthRecordDto[]> {
    const scope = resolveBranchScope(actor.user);
    return this.run(async (tx) => {
      const { via } = await assertCanViewHealth(tx, actor, customerId, lookupPhone);
      const rows = await this.records.findByCustomerWith(tx, customerId);
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'HEALTH_RECORD.VIEWED',
          // entityId là id khách nên entityType là bảng khách (không phải health_records).
          entityType: CUSTOMER_AUDIT_ENTITY.CUSTOMER,
          entityId: customerId,
          branchIds: auditBranches(scope),
          metadata: { via, surface: 'RECORD_LIST' },
        },
      ]);
      return rows.map(toHealthRecordDto);
    });
  }

  /** Nhãn "Mua cho" khách đã dùng (bệnh sử + dòng đơn), "Bản thân" đứng đầu. Cùng điều kiện truy cập như `list`. */
  forWhomLabels(customerId: string, lookupPhone: string | undefined, actor: RequestActor): Promise<string[]> {
    return this.run(async (tx) => {
      await assertCanViewHealth(tx, actor, customerId, lookupPhone);
      const [fromRecords, fromOrders] = await Promise.all([
        this.records.recordLabelsWith(tx, customerId),
        this.records.orderLabelsWith(tx, customerId),
      ]);
      return mergeForWhomLabels(fromRecords, fromOrders);
    });
  }

  /**
   * Khai một bản bệnh sử cho khách: kiểm quyền truy cập, đồng ý lưu thông tin sức khỏe, thêm bản, gắn khách vào chi
   * nhánh khai, ghi nhật ký. Chi nhánh khai theo `resolveWriteBranch` (quản trị toàn chuỗi phải gửi `branchId`).
   */
  createForCustomer(
    customerId: string,
    dto: { forWhom: string; content: string; consent?: boolean; lookupPhone?: string; branchId?: string },
    actor: RequestActor,
  ): Promise<HealthRecordDto> {
    const scope = resolveBranchScope(actor.user);
    const branchId = resolveWriteBranch(scope, dto.branchId);
    return this.run(async (tx) => {
      if (!(await this.customers.branchExistsWith(tx, branchId))) {
        throw new ErrorException({ code: ErrorCode.INVALID_REFERENCE, message: 'Chi nhánh không tồn tại' });
      }
      await assertCanViewHealth(tx, actor, customerId, dto.lookupPhone);
      const consentRecorded = await recordConsentIfNeeded(tx, customerId, dto.consent, actor);
      const { id } = await insertHealthRecord(tx, {
        customerId,
        orderId: null,
        branchId,
        forWhom: dto.forWhom,
        content: dto.content,
        createdBy: actor.user.userId,
      });
      await linkCustomerToBranch(tx, customerId, branchId);
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'HEALTH_RECORD.CREATED',
          entityType: CUSTOMER_AUDIT_ENTITY.HEALTH_RECORD,
          entityId: id,
          branchIds: [branchId],
          metadata: { customerId, consentRecorded },
        },
      ]);
      return toHealthRecordDto(await this.requireRecord(tx, id));
    });
  }

  /** Đánh dấu "không còn đúng" (nội dung không sửa). Đã đánh dấu rồi -> 409. */
  invalidate(id: string, reason: string, actor: RequestActor): Promise<HealthRecordDto> {
    const scope = resolveBranchScope(actor.user);
    return this.run(async (tx) => {
      const existing = await this.requireRecord(tx, id);
      await this.assertRecordInScope(tx, existing, scope);
      if (!(await this.records.invalidateWith(tx, id, reason, actor.user.userId))) {
        throw new ConflictException({
          code: ErrorCode.HEALTH_RECORD_ALREADY_INVALIDATED,
          message: 'Bản bệnh sử này đã được đánh dấu không còn đúng',
        });
      }
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'HEALTH_RECORD.INVALIDATED',
          entityType: CUSTOMER_AUDIT_ENTITY.HEALTH_RECORD,
          entityId: id,
          branchIds: auditBranches(scope),
          reason,
          metadata: { customerId: existing.customerId },
        },
      ]);
      return toInvalidatedHealthRecordDto(await this.requireRecord(tx, id));
    });
  }

  /**
   * Bản thuộc khách: người gọi phải thấy được khách (toàn chuỗi: mọi khách). Bản của đơn khách lẻ (chưa có khách):
   * chỉ chi nhánh đã khai (hoặc toàn chuỗi). Ngoài phạm vi -> 1600 như không có bản.
   */
  private async assertRecordInScope(
    tx: Prisma.TransactionClient,
    record: { customerId: string | null; branchId: string },
    scope: BranchScope,
  ): Promise<void> {
    if (scope.kind === 'ALL') return;
    if (record.customerId === null) {
      if (record.branchId !== scope.branchId) throw recordNotFound();
      return;
    }
    const visible = await this.customers.findVisibleWith(tx, record.customerId, scope.branchId);
    if (!visible) throw recordNotFound();
  }

  private async requireRecord(tx: Prisma.TransactionClient, id: string) {
    const row = await this.records.findByIdWith(tx, id);
    if (!row) throw recordNotFound();
    return row;
  }

  private run<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return runCustomerTransaction(this.prisma, work);
  }
}
