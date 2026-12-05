import { Prisma } from '@prisma/client';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';

export type BaseUnitCodeProblem = 'MISSING' | 'NOT_IN_PACKAGING';

/**
 * Luật R08 của CSDL Dược: đơn vị cơ bản của hàng gắn thuốc DQG phải có mã quốc gia, và mã đó phải thuộc quy cách đóng gói
 * (`drug_packagings`) của thuốc. Thuốc chưa có packagings (nguồn CSDL thiếu dữ liệu) thì KHÔNG chặn, kể cả đơn vị chưa có
 * mã: CSDL Dược kiểm `unit_id` theo packagings của từng thuốc nên rỗng thì mã nào cũng bị từ chối; dòng của thuốc đó bị
 * bỏ khỏi phiếu với lý do `NO_PACKAGING` (người dùng được cảnh báo ở form hàng hoá), lần đồng bộ sau có packagings thì tự gửi được.
 */
export function baseUnitCodeProblem(
  code: string | null | undefined,
  packagingCodes: readonly string[],
): BaseUnitCodeProblem | null {
  if (packagingCodes.length === 0) return null;
  if (!code) return 'MISSING';
  if (!packagingCodes.includes(code)) return 'NOT_IN_PACKAGING';
  return null;
}

export function baseUnitCodeException(
  problem: BaseUnitCodeProblem,
  unitName: string,
  packagingCodes: readonly string[],
): ErrorException {
  if (problem === 'MISSING') {
    return new ErrorException({
      code: ErrorCode.DQG_BASE_UNIT_CODE_REQUIRED,
      message: `Đơn vị cơ bản "${unitName}" chưa có mã đơn vị CSDL Dược - hãy ghép mã ở danh mục Đơn vị tính`,
    });
  }
  return new ErrorException({
    code: ErrorCode.DQG_BASE_UNIT_CODE_NOT_IN_PACKAGING,
    message: `Mã đơn vị CSDL Dược của đơn vị cơ bản "${unitName}" không thuộc quy cách đóng gói của thuốc (${packagingCodes.join(', ')})`,
    details: { packagingUnitCodes: [...packagingCodes] },
  });
}

export async function loadPackagingCodes(client: Prisma.TransactionClient, drugId: string): Promise<string[]> {
  const rows = await client.drugPackaging.findMany({ where: { drugId }, select: { nationalUnitCode: true } });
  return [...new Set(rows.map((row) => row.nationalUnitCode))];
}

/** Ném lỗi R08 nếu đơn vị cơ bản (mã `code`) không hợp với thuốc DQG `drugId`. */
export async function assertBaseUnitCode(
  client: Prisma.TransactionClient,
  drugId: string,
  unitName: string,
  code: string | null | undefined,
): Promise<void> {
  const packagingCodes = await loadPackagingCodes(client, drugId);
  const problem = baseUnitCodeProblem(code, packagingCodes);
  if (problem) throw baseUnitCodeException(problem, unitName, packagingCodes);
}
