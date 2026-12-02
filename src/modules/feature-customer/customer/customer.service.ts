import { Injectable } from '@nestjs/common';
import { Prisma, RecordStatus } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { rethrowDuplicate } from 'src/common/exceptions/prisma-error';
import { AuthRole } from 'src/common/types/common.enum';
import { ErrorCode } from 'src/common/types/error-code';
import { maskPhone } from 'src/common/utils/mask.util';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import type { AuditEntry } from 'src/providers/audit-log/audit-log.types';
import { type BranchScope, resolveBranchScope, scopedBranchFilter } from '../../feature-auth/permission/branch-scope';
import { permissionError } from '../../feature-auth/permission/permission.error';
import { PermissionService } from '../../feature-auth/permission/permission.service';
import { resolveWriteBranch } from '../../feature-inventory/core/inventory-scope';
import { linkCustomerToBranch } from '../core/customer-branch-link';
import { customerInUse, customerNotFound, customerPhoneExists } from '../core/customer-errors';
import { runCustomerTransaction } from '../core/customer-transaction';
import { CUSTOMER_MANAGE_PERMISSION } from '../core/customer.constants';
import { CustomerBranchProfileService } from './customer-branch-profile.service';
import { buildCustomerChanges, buildCustomerCreateData, customerAuditBase } from './customer-changes';
import { CustomerListService } from './customer-list.service';
import {
  CreateCustomerRequest,
  LinkBranchRequest,
  UpdateBranchProfileRequest,
  UpdateCustomerRequest,
} from './dtos/customer.request';
import { toCustomerDto, type CustomerDto } from './dtos/customer.response';
import { CustomerRepository } from './repositories/customer.repository';

/** Phạm vi chi nhánh ghi vào nhật ký: nhân viên chi nhánh -> chi nhánh mình; toàn chuỗi -> `[]`. */
const auditBranches = (scope: BranchScope): string[] => (scope.kind === 'BRANCH' ? [scope.branchId] : []);

/** Chi nhánh dùng để kiểm "khách này thấy được không": nhân viên chi nhánh -> chi nhánh mình; toàn chuỗi -> không giới hạn. */
const visibleBranch = (scope: BranchScope): string | undefined => (scope.kind === 'BRANCH' ? scope.branchId : undefined);

/**
 * Ghi khách trong pool chung. Mọi thao tác ghi đi chung transaction với dòng `audit_logs` của nó. Nhật ký không bao
 * giờ chứa tên, email, địa chỉ, CCCD: SĐT che còn 4 số cuối, trường cá nhân chỉ ghi tên trường đã đổi.
 */
@Injectable()
export class CustomerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customers: CustomerRepository,
    private readonly reader: CustomerListService,
    private readonly branchProfile: CustomerBranchProfileService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * Tra TRỌN SĐT trong pool chung (kể cả khách chi nhánh chưa từng bán). Không có -> `null`. Khách ngừng hoạt động
   * trả bình thường với `isActive: false`; khách đã xoá giữ SĐT nên trả 409 `CUSTOMER_PHONE_EXISTS`. Chưa liên kết
   * chi nhánh thì thông tin chỉ còn mã, tên, SĐT, trạng thái.
   */
  async findByExactPhone(phone: string, actor: RequestActor, requestedBranchId?: string) {
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), requestedBranchId);
    const row = await this.customers.findRowByPhone(phone, branchId);
    if (!row) return null;
    if (row.isDeleted) throw customerPhoneExists(row);
    const linkedToBranch = branchId ? row.branches.length > 0 : true;
    const customer: CustomerDto = toCustomerDto(row, { branchView: Boolean(branchId), redacted: !linkedToBranch });
    return { customer, linkedToBranch };
  }

  async create(dto: CreateCustomerRequest, actor: RequestActor) {
    const scope = resolveBranchScope(actor.user);
    const branchId = resolveWriteBranch(scope, dto.branchId);
    try {
      const id = await this.run(async (tx) => {
        if (!(await this.customers.branchExistsWith(tx, branchId))) {
          throw new ErrorException({ code: ErrorCode.INVALID_REFERENCE, message: 'Chi nhánh không tồn tại' });
        }
        const holder = await this.customers.findByPhone(tx, dto.phone);
        if (holder) throw customerPhoneExists(holder);

        const created = await this.customers.createWith(tx, {
          ...buildCustomerCreateData(dto),
          code: dto.code ?? (await this.customers.nextCodeWith(tx)),
          createdBy: actor.user.userId,
        });
        await linkCustomerToBranch(tx, created.id, branchId, created.createdAt);
        await this.audit.record(tx, auditActorOf(actor), [
          {
            event: 'CUSTOMER.CREATED',
            ...customerAuditBase(created, [branchId]),
            after: { code: created.code, phone: maskPhone(created.phone), type: created.type, source: 'ADMIN' },
          },
        ]);
        return created.id;
      });
      return await this.reader.getDetail(id, actor, branchId);
    } catch (error) {
      return this.rethrowPhoneRace(error, dto.phone);
    }
  }

  /** Đổi SĐT cần thêm `customer:manage` (SĐT là khoá tra cứu toàn chuỗi). Khách ngoài phạm vi -> 1600. */
  async update(id: string, dto: UpdateCustomerRequest, actor: RequestActor) {
    const scope = resolveBranchScope(actor.user);
    const viewBranch = scopedBranchFilter(scope, dto.branchId);
    try {
      await this.run(async (tx) => {
        const existing = await this.customers.findVisibleWith(tx, id, visibleBranch(scope));
        if (!existing) throw customerNotFound();

        const changes = buildCustomerChanges(existing, dto);
        if (changes.phoneChanged) {
          await this.assertCanManage(actor);
          const holder = await this.customers.findByPhone(tx, dto.phone as string);
          if (holder && holder.id !== id) throw customerPhoneExists(holder);
        }
        if (changes.changedFields.length === 0 && !changes.phoneChanged) return;

        const updated = await this.customers.updateWith(tx, id, {
          ...changes.data,
          updatedAt: new Date(),
          updatedBy: actor.user.userId,
        });
        const base = customerAuditBase(updated, auditBranches(scope));
        const entries: AuditEntry[] = [];
        if (changes.phoneChanged) {
          entries.push({
            event: 'CUSTOMER.PHONE_CHANGED' as const,
            ...base,
            before: { phone: maskPhone(existing.phone) },
            after: { phone: maskPhone(updated.phone) },
          });
        }
        if (changes.changedFields.length > 0) {
          entries.push({
            event: 'CUSTOMER.UPDATED' as const,
            ...base,
            metadata: { changedFields: changes.changedFields },
          });
        }
        await this.audit.record(tx, auditActorOf(actor), entries);
      });
      return await this.reader.getDetail(id, actor, viewBranch);
    } catch (error) {
      return this.rethrowPhoneRace(error, dto.phone, id);
    }
  }

  /** Nhóm và ghi chú của khách tại một chi nhánh (xem `CustomerBranchProfileService`). */
  updateBranchProfile(id: string, dto: UpdateBranchProfileRequest, actor: RequestActor) {
    return this.branchProfile.updateBranchProfile(id, dto, actor);
  }

  /** Gắn khách đã có trong pool vào chi nhánh (xem `CustomerBranchProfileService`). */
  linkBranch(id: string, dto: LinkBranchRequest, actor: RequestActor) {
    return this.branchProfile.linkBranch(id, dto, actor);
  }

  /** Ngừng hoạt động / bật lại. Đã đúng trạng thái thì không ghi gì. */
  async setStatus(id: string, active: boolean, actor: RequestActor) {
    const scope = resolveBranchScope(actor.user);
    const target = active ? RecordStatus.ACTIVE : RecordStatus.INACTIVE;
    await this.run(async (tx) => {
      const existing = await this.customers.findVisibleWith(tx, id, visibleBranch(scope));
      if (!existing) throw customerNotFound();
      if (existing.status === target) return;
      await this.customers.updateWith(tx, id, { status: target, updatedAt: new Date(), updatedBy: actor.user.userId });
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: active ? 'CUSTOMER.ACTIVATED' : 'CUSTOMER.DEACTIVATED',
          ...customerAuditBase(existing, auditBranches(scope)),
          before: { status: existing.status },
          after: { status: target },
        },
      ]);
    });
    return this.reader.getDetail(id, actor);
  }

  /**
   * Xoá CỨNG khi khách chưa có đơn (giải phóng SĐT; dòng liên kết chi nhánh và địa chỉ xoá theo FK Cascade). Đã có
   * đơn -> 409 `CUSTOMER_IN_USE` (phase 2: có bệnh sử cũng 409), chỉ được ngừng hoạt động.
   */
  async remove(id: string, actor: RequestActor): Promise<{ success: true }> {
    const scope = resolveBranchScope(actor.user);
    await this.run(async (tx) => {
      // Khoá dòng khách trước khi đếm: đơn đang tạo cho khách (FK khoá dòng này) phải commit xong, không lọt đơn mồ côi.
      if (!(await this.customers.lockRow(tx, id))) throw customerNotFound();
      const existing = await this.customers.findVisibleWith(tx, id, visibleBranch(scope));
      if (!existing) throw customerNotFound();

      const orderCount = await this.customers.countOrders(tx, id);
      // Bệnh sử chỉ thêm, FK Restrict: không chặn ở đây thì xoá khách sẽ nổ 500.
      const healthRecordCount = await this.customers.countHealthRecords(tx, id);
      if (orderCount > 0 || healthRecordCount > 0) throw customerInUse(orderCount, healthRecordCount);

      // Ghi nhật ký TRƯỚC khi xoá, cùng transaction (nhật ký theo entityId, không có FK nên còn lại sau khi xoá).
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'CUSTOMER.DELETED',
          ...customerAuditBase(existing, auditBranches(scope)),
          before: { code: existing.code, phone: maskPhone(existing.phone), status: existing.status },
        },
      ]);
      await this.customers.deleteWith(tx, id);
    });
    return { success: true };
  }

  /** Chỉ người có `customer:manage` (SUPER_ADMIN luôn có) được đổi SĐT. */
  private async assertCanManage(actor: RequestActor): Promise<void> {
    if (actor.user.role === AuthRole.SUPER_ADMIN) return;
    const granted = await this.permissions.getGrantedCodes(actor.user.role);
    if (!granted.has(CUSTOMER_MANAGE_PERMISSION)) {
      throw permissionError(ErrorCode.PERMISSION_DENIED, 'Đổi SĐT khách hàng cần quyền customer:manage');
    }
  }

  /**
   * Hai request song song cùng vượt bước kiểm SĐT rồi cùng ghi: DB báo P2002. Trùng SĐT -> trả 409 kèm khách đã có
   * như đường kiểm trước; trùng mã (hoặc không phải SĐT) -> 1601.
   */
  private async rethrowPhoneRace(error: unknown, phone: string | undefined, selfId?: string): Promise<never> {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && phone) {
      const holder = await this.customers.findByPhone(this.prisma, phone);
      if (holder && holder.id !== selfId) throw customerPhoneExists(holder);
    }
    return rethrowDuplicate(error);
  }

  private run<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return runCustomerTransaction(this.prisma, work);
  }
}
