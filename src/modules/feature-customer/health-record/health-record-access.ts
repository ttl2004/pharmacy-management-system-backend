import type { Prisma } from '@prisma/client';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorCode } from 'src/common/types/error-code';
import { normalizeVietnamPhone } from 'src/common/utils/phone.util';
import { resolveBranchScope } from '../../feature-auth/permission/branch-scope';
import { permissionError } from '../../feature-auth/permission/permission.error';
import { customerNotFound } from '../core/customer-errors';
import type { HealthViewVia } from './health-record.constants';

/**
 * Kiểm "người này được xem/khai bệnh sử của khách này không" (spec 5.3). Khách không có hoặc đã xoá -> 1600 như
 * module khách; có khách mà không đủ điều kiện -> 403 (khác 1600 vì nhân viên đã biết khách tồn tại qua tra SĐT).
 *
 * - `CHAIN`: quản trị toàn chuỗi.
 * - `BRANCH`: khách đã có dòng `customer_branches` ở chi nhánh của người gọi.
 * - `COUNTER_LOOKUP`: nhân viên vừa gõ đúng trọn SĐT của khách ("tra cứu tại quầy"). `lookupPhone` được chuẩn hoá
 *   như DTO khách (`normalizeVietnamPhone`) rồi so với `customers.phone`.
 */
export async function assertCanViewHealth(
  tx: Prisma.TransactionClient,
  actor: RequestActor,
  customerId: string,
  lookupPhone?: string,
): Promise<{ via: HealthViewVia }> {
  const scope = resolveBranchScope(actor.user);
  const customer = await tx.customer.findFirst({
    where: { id: customerId, isDeleted: false },
    select: { phone: true },
  });
  if (!customer) throw customerNotFound();

  if (scope.kind === 'ALL') return { via: 'CHAIN' };

  const link = await tx.customerBranch.findUnique({
    where: { customerId_branchId: { customerId, branchId: scope.branchId } },
    select: { customerId: true },
  });
  if (link) return { via: 'BRANCH' };

  const typed = lookupPhone ? normalizeVietnamPhone(lookupPhone) : '';
  if (typed && typed === customer.phone) return { via: 'COUNTER_LOOKUP' };

  throw permissionError(
    ErrorCode.PERMISSION_DENIED,
    'Khách chưa có ở chi nhánh này: cần nhập đúng trọn SĐT khách để xem bệnh sử',
  );
}
