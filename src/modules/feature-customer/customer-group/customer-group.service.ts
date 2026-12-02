import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { diffFields, pickAuditFields } from 'src/providers/audit-log/audit-diff';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { resolveBranchScope, scopedBranchFilter } from '../../feature-auth/permission/branch-scope';
import { resolveWriteBranch } from '../../feature-inventory/core/inventory-scope';
import { runCustomerTransaction } from '../core/customer-transaction';
import { CUSTOMER_AUDIT_ENTITY } from '../core/customer.constants';
import { CustomerGroupRepository } from './customer-group.repository';
import { CreateCustomerGroupRequest, CustomerGroupQuery, UpdateCustomerGroupRequest } from './dtos/customer-group.request';
import { type CustomerGroupDto, type CustomerGroupRow, toCustomerGroupDto } from './dtos/customer-group.response';

const AUDITED_FIELDS = ['name', 'note'] as const;

/** Nhãn = tên nhóm; nhóm thuộc đúng một chi nhánh nên nhật ký gắn chi nhánh đó. */
const auditBase = (group: Pick<CustomerGroupRow, 'id' | 'name' | 'branchId'>) => ({
  entityType: CUSTOMER_AUDIT_ENTITY.CUSTOMER_GROUP,
  entityId: group.id,
  entityLabel: group.name,
  branchIds: [group.branchId],
});

const notFound = () => new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Nhóm khách không tồn tại' });

const nameExists = () =>
  new ConflictException({ code: ErrorCode.DUPLICATE_CODE, message: 'Tên nhóm khách đã tồn tại trong chi nhánh này' });

/**
 * Nhóm khách của MỘT chi nhánh (chỉ để phân loại/lọc). Nhân viên chi nhánh chỉ thấy và sửa nhóm của chi nhánh mình;
 * nhóm ngoài phạm vi trả 1600 như không tồn tại. Mọi thao tác ghi đi chung transaction với dòng nhật ký.
 */
@Injectable()
export class CustomerGroupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly groups: CustomerGroupRepository,
    private readonly audit: AuditLogService,
  ) {}

  async list(query: CustomerGroupQuery, actor: RequestActor): Promise<CustomerGroupDto[]> {
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), query.branchId);
    return (await this.groups.findAll(branchId)).map(toCustomerGroupDto);
  }

  async create(dto: CreateCustomerGroupRequest, actor: RequestActor): Promise<CustomerGroupDto> {
    const branchId = resolveWriteBranch(resolveBranchScope(actor.user), dto.branchId);
    try {
      const created = await this.run(async (tx) => {
        if (!(await this.groups.branchExistsWith(tx, branchId))) {
          throw new ErrorException({ code: ErrorCode.INVALID_REFERENCE, message: 'Chi nhánh không tồn tại' });
        }
        if (await this.groups.nameTakenWith(tx, branchId, dto.name)) throw nameExists();
        const row = await this.groups.createWith(tx, {
          branchId,
          name: dto.name,
          note: dto.note ?? null,
          createdBy: actor.user.userId,
        });
        await this.audit.record(tx, auditActorOf(actor), [
          { event: 'CUSTOMER_GROUP.CREATED', ...auditBase(row), after: pickAuditFields(row, AUDITED_FIELDS) },
        ]);
        return row;
      });
      return toCustomerGroupDto(created);
    } catch (error) {
      return this.rethrowNameRace(error);
    }
  }

  async update(id: string, dto: UpdateCustomerGroupRequest, actor: RequestActor): Promise<CustomerGroupDto> {
    if (dto.name === undefined && dto.note === undefined) {
      throw new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message: 'Cần gửi ít nhất một trường để cập nhật' });
    }
    const scopeBranch = scopedBranchFilter(resolveBranchScope(actor.user));
    try {
      const updated = await this.run(async (tx) => {
        const existing = await this.groups.findInScopeWith(tx, id, scopeBranch);
        if (!existing) throw notFound();
        if (dto.name !== undefined && (await this.groups.nameTakenWith(tx, existing.branchId, dto.name, id))) {
          throw nameExists();
        }
        const changes: { name?: string; note?: string | null } = {};
        if (dto.name !== undefined) changes.name = dto.name;
        if (dto.note !== undefined) changes.note = dto.note;
        const diff = diffFields(existing, changes, AUDITED_FIELDS);
        if (!diff) return existing;

        const row = await this.groups.updateWith(tx, id, { ...changes, updatedAt: new Date(), updatedBy: actor.user.userId });
        await this.audit.record(tx, auditActorOf(actor), [{ event: 'CUSTOMER_GROUP.UPDATED', ...auditBase(row), ...diff }]);
        return row;
      });
      return toCustomerGroupDto(updated);
    } catch (error) {
      return this.rethrowNameRace(error);
    }
  }

  /** Xoá cứng; khách đang thuộc nhóm được đưa về chưa phân nhóm trong cùng transaction (FK cũng SetNull, đây là bước tường minh để đếm). */
  async remove(id: string, actor: RequestActor): Promise<{ success: true }> {
    const scopeBranch = scopedBranchFilter(resolveBranchScope(actor.user));
    await this.run(async (tx) => {
      const existing = await this.groups.findInScopeWith(tx, id, scopeBranch);
      if (!existing) throw notFound();
      const detached = await this.groups.detachMembersWith(tx, id);
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'CUSTOMER_GROUP.DELETED',
          ...auditBase(existing),
          before: { ...pickAuditFields(existing, AUDITED_FIELDS), detachedCustomers: detached },
        },
      ]);
      await this.groups.deleteWith(tx, id);
    });
    return { success: true };
  }

  /** Hai request song song cùng vượt bước kiểm tên rồi cùng ghi: DB báo P2002 -> trả cùng 409 như bước kiểm trước. */
  private rethrowNameRace(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw nameExists();
    throw error;
  }

  private run<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return runCustomerTransaction(this.prisma, work);
  }
}
