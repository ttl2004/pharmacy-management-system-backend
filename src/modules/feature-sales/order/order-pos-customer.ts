import { Prisma, RecordStatus } from '@prisma/client';
import { invalidReference } from 'src/modules/feature-inventory/core/inventory.error';
import type { OrderRepository, PosCustomer } from './repositories/order.repository';

/**
 * Người mua tại quầy (S9): tìm khách theo SĐT trong pool chung, chưa có thì hệ thống tạo (tên mặc định `Khách <SĐT>`).
 * Khách đã ngừng hoạt động hoặc đã bị xoá mềm thì không dùng được (1602). Dùng chung cho lập đơn và gắn SĐT vào đơn khách lẻ.
 */
export async function resolvePosCustomer(
  orders: OrderRepository,
  tx: Prisma.TransactionClient,
  input: { phone: string; name: string | undefined; actorId: string },
): Promise<PosCustomer> {
  const customer = await orders.upsertCustomerByPhone(tx, {
    phone: input.phone,
    name: input.name ?? `Khách ${input.phone}`,
    actorId: input.actorId,
  });
  if (customer.isDeleted || customer.status !== RecordStatus.ACTIVE) {
    throw invalidReference('khách hàng đã ngừng hoạt động hoặc đã bị xoá');
  }
  return customer;
}
