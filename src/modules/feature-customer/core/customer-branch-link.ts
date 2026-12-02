import { Prisma } from '@prisma/client';

/**
 * Gắn khách vào một chi nhánh (tạo dòng `customer_branches` nếu chưa có). Chi nhánh nào có dòng này thì thấy khách.
 *
 * Dùng `createMany({ skipDuplicates: true })` = `INSERT ... ON CONFLICT DO NOTHING`: dòng đã có thì KHÔNG bị ghi đè
 * (giữ nguyên `firstSeenAt`, nhóm, ghi chú) và hai request song song cùng một cặp khách-chi nhánh không bao giờ ném
 * P2002 hay làm hỏng transaction của nhau.
 *
 * `created` = lần gọi này thực sự chèn dòng mới (count > 0). Task bán hàng POS và phase 2 cùng gọi hàm này trong
 * transaction của mình.
 */
export async function linkCustomerToBranch(
  tx: Prisma.TransactionClient,
  customerId: string,
  branchId: string,
  at: Date = new Date(),
): Promise<{ created: boolean }> {
  const { count } = await tx.customerBranch.createMany({
    data: [{ customerId, branchId, firstSeenAt: at }],
    skipDuplicates: true,
  });
  return { created: count > 0 };
}
