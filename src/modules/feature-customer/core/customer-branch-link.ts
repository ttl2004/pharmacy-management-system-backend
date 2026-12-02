import { Prisma } from '@prisma/client';

/**
 * Gắn khách vào một chi nhánh (tạo dòng `customer_branches` nếu chưa có). Chi nhánh nào có dòng này thì thấy khách.
 *
 * Dùng upsert với `update: {}` nên KHÔNG ghi đè `firstSeenAt` (và nhóm, ghi chú) của dòng đã có. Hai request song song
 * cùng gắn một cặp khách-chi nhánh vẫn an toàn: Postgres xử lý `INSERT ... ON CONFLICT` nguyên tử.
 *
 * `created` cho biết lần gọi này có tạo dòng mới không (dựa vào việc cặp khoá đã có hay chưa trước upsert).
 * Task bán hàng POS và phase 2 cùng gọi hàm này trong transaction của mình.
 */
export async function linkCustomerToBranch(
  tx: Prisma.TransactionClient,
  customerId: string,
  branchId: string,
  at: Date = new Date(),
): Promise<{ created: boolean }> {
  const where = { customerId_branchId: { customerId, branchId } };
  const existing = await tx.customerBranch.findUnique({ where, select: { customerId: true } });
  if (existing) return { created: false };

  // Chen giữa findUnique và upsert có thể có request khác tạo trước: upsert vẫn đúng, chỉ báo `created` hơi thừa.
  await tx.customerBranch.upsert({
    where,
    create: { customerId, branchId, firstSeenAt: at },
    update: {},
  });
  return { created: true };
}
