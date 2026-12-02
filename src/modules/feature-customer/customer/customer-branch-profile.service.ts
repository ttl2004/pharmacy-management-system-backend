import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { resolveBranchScope } from '../../feature-auth/permission/branch-scope';
import { resolveWriteBranch } from '../../feature-inventory/core/inventory-scope';
import { linkCustomerToBranch } from '../core/customer-branch-link';
import { customerNotFound } from '../core/customer-errors';
import { runCustomerTransaction } from '../core/customer-transaction';
import { customerAuditBase } from './customer-changes';
import { CustomerListService } from './customer-list.service';
import { LinkBranchRequest, UpdateBranchProfileRequest } from './dtos/customer.request';
import { CustomerRepository } from './repositories/customer.repository';

/**
 * Phần của khách gắn với MỘT chi nhánh: nhóm, ghi chú (`customer_branches`) và việc gắn khách vào chi nhánh.
 * Nhật ký không chứa nội dung ghi chú (có thể là thông tin sức khoẻ), chỉ ghi nó có đổi hay không.
 */
@Injectable()
export class CustomerBranchProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customers: CustomerRepository,
    private readonly reader: CustomerListService,
    private readonly audit: AuditLogService,
  ) {}

  /** Nhóm và ghi chú của khách tại một chi nhánh. Nhóm phải thuộc đúng chi nhánh đó. */
  async updateBranchProfile(id: string, dto: UpdateBranchProfileRequest, actor: RequestActor) {
    const branchId = resolveWriteBranch(resolveBranchScope(actor.user), dto.branchId);
    await runCustomerTransaction(this.prisma, async (tx) => {
      const customer = await this.customers.findVisibleWith(tx, id, branchId);
      const link = customer ? await this.customers.findBranchLinkWith(tx, id, branchId) : null;
      if (!customer || !link) throw customerNotFound();
      if (dto.groupId && !(await this.customers.groupInBranchWith(tx, dto.groupId, branchId))) {
        throw new ErrorException({
          code: ErrorCode.INVALID_REFERENCE,
          message: 'Nhóm khách không tồn tại hoặc không thuộc chi nhánh này',
        });
      }
      const groupChanged = link.groupId !== dto.groupId;
      const noteChanged = (link.note ?? null) !== dto.note;
      if (!groupChanged && !noteChanged) return;

      await this.customers.updateBranchLinkWith(tx, id, branchId, {
        groupId: dto.groupId,
        note: dto.note,
        ...(noteChanged ? { noteUpdatedAt: new Date(), noteUpdatedBy: actor.user.userId } : {}),
      });
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'CUSTOMER.BRANCH_PROFILE_UPDATED',
          ...customerAuditBase(customer, [branchId]),
          before: { groupId: link.groupId },
          after: { groupId: dto.groupId },
          metadata: { noteChanged },
        },
      ]);
    });
    return this.reader.getDetail(id, actor, branchId);
  }

  /** Gắn khách đã có trong pool vào chi nhánh (sau khi tạo trùng SĐT nhận 409). Khách đã xoá -> 1600. */
  async linkBranch(id: string, dto: LinkBranchRequest, actor: RequestActor) {
    const branchId = resolveWriteBranch(resolveBranchScope(actor.user), dto.branchId);
    await runCustomerTransaction(this.prisma, async (tx) => {
      // Cố ý không kiểm "chi nhánh đã thấy khách": đây chính là đường để chi nhánh nhận khách có sẵn trong pool.
      const customer = await this.customers.findVisibleWith(tx, id);
      if (!customer) throw customerNotFound();
      if (!(await this.customers.branchExistsWith(tx, branchId))) {
        throw new ErrorException({ code: ErrorCode.INVALID_REFERENCE, message: 'Chi nhánh không tồn tại' });
      }
      const { created } = await linkCustomerToBranch(tx, id, branchId);
      if (!created) return;
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'CUSTOMER.UPDATED',
          ...customerAuditBase(customer, [branchId]),
          metadata: { linkedBranchId: branchId },
        },
      ]);
    });
    return this.reader.getDetail(id, actor, branchId);
  }
}
