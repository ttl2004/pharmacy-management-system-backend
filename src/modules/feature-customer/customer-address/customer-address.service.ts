import { Injectable } from '@nestjs/common';
import type { Customer, CustomerAddress, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { type BranchScope, resolveBranchScope } from '../../feature-auth/permission/branch-scope';
import { customerNotFound } from '../core/customer-errors';
import { runCustomerTransaction } from '../core/customer-transaction';
import { CUSTOMER_AUDIT_ENTITY } from '../core/customer.constants';
import { CustomerRepository } from '../customer/repositories/customer.repository';
import { CustomerAddressRepository } from './customer-address.repository';
import { CreateCustomerAddressRequest, UpdateCustomerAddressRequest } from './dtos/customer-address.request';
import { type CustomerAddressDto, toCustomerAddressDto } from './dtos/customer-address.response';

const EDITABLE_FIELDS = ['label', 'receiverName', 'phone', 'address', 'province', 'ward'] as const;

/** Chi nhánh dùng để kiểm "khách này thấy được không": nhân viên chi nhánh -> chi nhánh mình; toàn chuỗi -> không giới hạn. */
const visibleBranch = (scope: BranchScope): string | undefined => (scope.kind === 'BRANCH' ? scope.branchId : undefined);

/**
 * Nhật ký địa chỉ chỉ ghi id và tên trường đã đổi, KHÔNG ghi nội dung địa chỉ/SĐT người nhận (dữ liệu cá nhân).
 * Nhãn = mã khách; chi nhánh = phạm vi của người thao tác (toàn chuỗi -> `[]`), giống nhật ký của khách.
 */
const auditBase = (address: Pick<CustomerAddress, 'id'>, customer: Pick<Customer, 'code'>, scope: BranchScope) => ({
  entityType: CUSTOMER_AUDIT_ENTITY.CUSTOMER_ADDRESS,
  entityId: address.id,
  entityLabel: customer.code,
  branchIds: scope.kind === 'BRANCH' ? [scope.branchId] : [],
});

/**
 * Địa chỉ nhận hàng của khách, dùng chung toàn chuỗi (không theo chi nhánh). Truy cập địa chỉ đòi hỏi khách chủ của
 * nó nằm trong phạm vi chi nhánh của người gọi; ngoài phạm vi trả 1600 "Khách hàng không tồn tại".
 */
@Injectable()
export class CustomerAddressService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly addresses: CustomerAddressRepository,
    private readonly customers: CustomerRepository,
    private readonly audit: AuditLogService,
  ) {}

  list(customerId: string, actor: RequestActor): Promise<CustomerAddressDto[]> {
    const scope = resolveBranchScope(actor.user);
    return this.run(async (tx) => {
      await this.requireVisibleCustomer(tx, customerId, scope);
      return (await this.addresses.findByCustomerWith(tx, customerId)).map(toCustomerAddressDto);
    });
  }

  create(customerId: string, dto: CreateCustomerAddressRequest, actor: RequestActor): Promise<CustomerAddressDto> {
    const scope = resolveBranchScope(actor.user);
    return this.run(async (tx) => {
      const customer = await this.requireVisibleCustomer(tx, customerId, scope);
      const created = await this.addresses.createWith(tx, {
        customerId,
        label: dto.label ?? '',
        receiverName: dto.receiverName ?? '',
        phone: dto.phone ?? '',
        address: dto.address,
        province: dto.province ?? '',
        ward: dto.ward ?? '',
        createdBy: actor.user.userId,
      });
      await this.audit.record(tx, auditActorOf(actor), [
        { event: 'CUSTOMER_ADDRESS.CREATED', ...auditBase(created, customer, scope), after: { customerId } },
      ]);
      return toCustomerAddressDto(created);
    });
  }

  update(id: string, dto: UpdateCustomerAddressRequest, actor: RequestActor): Promise<CustomerAddressDto> {
    const scope = resolveBranchScope(actor.user);
    return this.run(async (tx) => {
      const { existing, customer } = await this.requireAccessibleAddress(tx, id, scope);
      const changedFields = EDITABLE_FIELDS.filter((field) => dto[field] !== undefined && dto[field] !== existing[field]);
      if (changedFields.length === 0) return toCustomerAddressDto(existing);

      const data: Prisma.CustomerAddressUncheckedUpdateInput = { updatedAt: new Date(), updatedBy: actor.user.userId };
      for (const field of changedFields) data[field] = dto[field];
      const updated = await this.addresses.updateWith(tx, id, data);
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'CUSTOMER_ADDRESS.UPDATED',
          ...auditBase(updated, customer, scope),
          metadata: { customerId: updated.customerId, changedFields },
        },
      ]);
      return toCustomerAddressDto(updated);
    });
  }

  async remove(id: string, actor: RequestActor): Promise<{ success: true }> {
    const scope = resolveBranchScope(actor.user);
    await this.run(async (tx) => {
      const { existing, customer } = await this.requireAccessibleAddress(tx, id, scope);
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'CUSTOMER_ADDRESS.DELETED',
          ...auditBase(existing, customer, scope),
          before: { customerId: existing.customerId },
        },
      ]);
      await this.addresses.deleteWith(tx, id);
    });
    return { success: true };
  }

  private async requireVisibleCustomer(tx: Prisma.TransactionClient, customerId: string, scope: BranchScope) {
    const customer = await this.customers.findVisibleWith(tx, customerId, visibleBranch(scope));
    if (!customer) throw customerNotFound();
    return customer;
  }

  /** Địa chỉ không có hoặc khách chủ nằm ngoài phạm vi: cùng một lỗi 1600 để không lộ địa chỉ có tồn tại hay không. */
  private async requireAccessibleAddress(tx: Prisma.TransactionClient, id: string, scope: BranchScope) {
    const existing = await this.addresses.findByIdWith(tx, id);
    if (!existing) throw customerNotFound();
    const customer = await this.requireVisibleCustomer(tx, existing.customerId, scope);
    return { existing, customer };
  }

  private run<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return runCustomerTransaction(this.prisma, work);
  }
}
