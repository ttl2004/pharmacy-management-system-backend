import { Prisma } from '@prisma/client';

const MAX_CODE_ATTEMPTS = 5;

/**
 * Mã `KH` + 6 số từ `customer_code_seq`. Số vượt 999999 giữ nguyên mọi chữ số (không cắt như `lpad`).
 * Bỏ qua mã đã bị khách khác chiếm (mã nhập tay) bằng cách lấy số tiếp theo, tối đa 5 lần.
 * Dùng chung cho form tạo khách và luồng POS tự tạo khách.
 */
export async function nextCustomerCode(tx: Prisma.TransactionClient): Promise<string> {
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
    const rows = await tx.$queryRaw<{ code: string }[]>(
      Prisma.sql`SELECT 'KH' || repeat('0', GREATEST(0, 6 - length(s.n::text))) || s.n::text AS code FROM (SELECT nextval('customer_code_seq') AS n) s`,
    );
    const code = rows[0].code;
    if ((await tx.customer.count({ where: { code } })) === 0) return code;
  }
  throw new Error('Không sinh được mã khách hàng chưa dùng');
}
