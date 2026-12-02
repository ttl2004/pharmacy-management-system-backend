import { ConflictException, Injectable } from '@nestjs/common';
import { OrderStatus, type Prisma } from '@prisma/client';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorCode } from 'src/common/types/error-code';
import { maskPhone } from 'src/common/utils/mask.util';
import { resolveBranchScope } from 'src/modules/feature-auth/permission/branch-scope';
import { linkCustomerToBranch } from 'src/modules/feature-customer/core/customer-branch-link';
import { CUSTOMER_AUDIT_ENTITY } from 'src/modules/feature-customer/core/customer.constants';
import { branchWhere } from 'src/modules/feature-inventory/core/inventory-scope';
import { InventoryTransactions } from 'src/modules/feature-inventory/core/inventory-transactions';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { orderErrors } from '../core/sales.error';
import type { AttachOrderCustomerRequest } from './dtos/order-health.request';
import { resolvePosCustomer } from './order-pos-customer';
import { orderAudit } from './order.service';
import { OrderRepository } from './repositories/order.repository';

export interface AttachOrderCustomerResult {
  orderId: string;
  customer: { id: string; code: string; name: string; phone: string };
  /** Số bản bệnh sử của đơn vừa được chuyển về khách. */
  movedHealthRecords: number;
}

/** Gắn SĐT cho đơn khách lẻ: một transaction, không giới hạn thời hạn và trạng thái đơn (kể cả đã huỷ). */
@Injectable()
export class OrderCustomerService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly transactions: InventoryTransactions,
    private readonly audit: AuditLogService,
  ) {}

  async attach(orderId: string, dto: AttachOrderCustomerRequest, actor: RequestActor): Promise<AttachOrderCustomerResult> {
    const scope = resolveBranchScope(actor.user);
    const actorId = actor.user.userId;

    return this.transactions.run(async ({ tx }) => {
      const head = await this.orders.findHead(tx, orderId, branchWhere(scope));
      if (!head) throw orderErrors.notFound();
      if (head.customerId) throw alreadyAttached();

      const customer = await resolvePosCustomer(this.orders, tx, { phone: dto.phone, name: dto.name, actorId });
      // Chiếm đơn bằng cập nhật có điều kiện: hai request gắn song song chỉ một bên thắng, bên kia 409 và rollback hết.
      const claimed = await this.orders.claim(tx, orderId, { customerId: null }, {
        customerId: customer.id,
        // Đơn đã huỷ: người huỷ suy từ `updatedByUser` nên không được ghi đè; người gắn vẫn có trong audit.
        ...(head.status === OrderStatus.CANCELLED ? {} : { updatedAt: new Date(), updatedBy: actorId }),
      });
      if (!claimed) throw alreadyAttached();

      await linkCustomerToBranch(tx, customer.id, head.branchId);
      const movedHealthRecords = await this.moveHealthRecords(tx, orderId, customer.id, actorId);
      const profile = await tx.customer.findUniqueOrThrow({
        where: { id: customer.id },
        select: { id: true, code: true, name: true, phone: true },
      });

      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'ORDER.CUSTOMER_ATTACHED',
          ...orderAudit(head),
          before: { customerId: null },
          after: { customerId: customer.id, phoneNumber: maskPhone(dto.phone) },
          metadata: { customerId: customer.id, createdCustomer: customer.created, movedHealthRecords },
        },
        ...(customer.created
          ? [
              {
                event: 'CUSTOMER.CREATED' as const,
                entityType: CUSTOMER_AUDIT_ENTITY.CUSTOMER,
                entityId: customer.id,
                branchIds: [head.branchId],
                searchTerms: [head.code],
                after: { phoneNumber: maskPhone(dto.phone), source: 'POS' },
                metadata: { orderId, orderCode: head.code },
              },
            ]
          : []),
      ]);
      return { orderId, customer: profile, movedHealthRecords };
    });
  }

  /**
   * Chuyển bản bệnh sử khai lúc bán (customerId NULL) về khách. Lời đồng ý khi bán chuyển theo: chỉ ghi
   * `healthConsentAt/By` khi khách chưa có (không ghi đè lời đồng ý cũ), lấy từ bản sớm nhất của đơn.
   */
  private async moveHealthRecords(
    tx: Prisma.TransactionClient,
    orderId: string,
    customerId: string,
    actorId: string,
  ): Promise<number> {
    const earliest = await tx.healthRecord.findFirst({
      where: { orderId, customerId: null },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true, createdBy: true },
    });
    if (!earliest) return 0;
    const { count } = await tx.healthRecord.updateMany({ where: { orderId, customerId: null }, data: { customerId } });
    if (count > 0) {
      await tx.customer.updateMany({
        where: { id: customerId, healthConsentAt: null },
        data: { healthConsentAt: earliest.createdAt, healthConsentBy: earliest.createdBy ?? actorId },
      });
    }
    return count;
  }
}

function alreadyAttached(): ConflictException {
  return new ConflictException({
    code: ErrorCode.ORDER_CUSTOMER_ALREADY_ATTACHED,
    message: 'Đơn này đã gắn khách hàng, không gắn lại được',
  });
}
