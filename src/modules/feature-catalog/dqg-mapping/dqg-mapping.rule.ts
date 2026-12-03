import { Prisma } from '@prisma/client';

export type DqgMappingProblem = 'NOT_DQG' | 'NO_PACKAGING' | 'MISSING_UNIT_CODE' | 'UNIT_NOT_IN_PACKAGING';

/**
 * Định nghĩa DUY NHẤT của "thuốc chưa ghép mã đầy đủ" (khớp điều kiện bỏ dòng ở `DqgPayloadBuilder`): thuốc phải là DQG,
 * thuốc phải có quy cách đóng gói (CSDL Dược kiểm `unit_id` theo packagings của từng thuốc; thuốc nguồn thiếu quy cách thì
 * mã nào cũng bị từ chối nên không gửi được, người dùng không sửa được — `NO_PACKAGING`), đơn vị cơ bản phải có mã quốc gia
 * (mã ở `product_units`, không có thì lấy mã ở `units`) và mã đó phải thuộc quy cách đóng gói của thuốc. Thứ tự kiểm:
 * NOT_DQG, NO_PACKAGING, MISSING_UNIT_CODE, UNIT_NOT_IN_PACKAGING. Trả `null` = đã ghép đủ.
 * Bản SQL `UNMAPPED_DRUG_PREDICATE` (số "chưa ghép mã") cùng nghĩa với hàm này TRỪ `NO_PACKAGING`: hàm này trả
 * `NO_PACKAGING` (≠ null, màn Ghép mã vẫn hiện nhãn riêng) nhưng SQL không đếm vì người dùng không sửa được, chỉ chờ CSDL bổ sung.
 */
export function dqgMappingProblem(input: {
  source: string | null | undefined;
  baseUnitCode: string | null | undefined;
  packagingCodes: readonly string[];
}): DqgMappingProblem | null {
  if (input.source !== 'DQG') return 'NOT_DQG';
  if (input.packagingCodes.length === 0) return 'NO_PACKAGING';
  if (!input.baseUnitCode) return 'MISSING_UNIT_CODE';
  if (!input.packagingCodes.includes(input.baseUnitCode)) return 'UNIT_NOT_IN_PACKAGING';
  return null;
}

/** Mã đơn vị cơ bản theo đúng cách builder lấy: mã của `product_units`, thiếu thì mã của `units`. */
export function baseUnitNationalCode(
  units: readonly { isBaseUnit: boolean; nationalUnitCode: string | null; unit: { nationalUnitCode: string | null } }[],
): string | null {
  const base = units.find((row) => row.isBaseUnit);
  return base?.nationalUnitCode ?? base?.unit.nationalUnitCode ?? null;
}

/**
 * Điều kiện SQL (bí danh `p` = products, `d` = drugs) cho thuốc CẦN ghép mã — cùng nghĩa với `dqgMappingProblem` trừ
 * `NO_PACKAGING`: thuốc DQG không có dòng `drug_packagings` nào KHÔNG được đếm (không ghép mã nào gửi được, chờ CSDL bổ sung).
 * Dùng EXISTS nên hàng có nhiều đơn vị cơ bản chưa xoá (không hợp lệ) tính đã ghép nếu một trong số đó khớp; hàm TS và
 * builder đều lấy đơn vị cơ bản đầu tiên theo (isBaseUnit, conversionRate, createdAt, id) nên dữ liệu bình thường luôn khớp.
 */
export const UNMAPPED_DRUG_PREDICATE = Prisma.sql`
  p."isDeleted" = false AND p."type" = 'DRUG'
  AND (d."id" IS NULL OR d."source" <> 'DQG' OR (
    EXISTS (SELECT 1 FROM "drug_packagings" any_dp WHERE any_dp."drugId" = d."id")
    AND NOT EXISTS (
      SELECT 1 FROM "product_units" pu
      JOIN "units" u ON u."id" = pu."unitId"
      JOIN "drug_packagings" dp ON dp."drugId" = d."id"
        AND dp."nationalUnitCode" = COALESCE(pu."nationalUnitCode", u."nationalUnitCode")
      WHERE pu."productId" = p."id" AND pu."isBaseUnit" = true AND pu."isDeleted" = false)))`;
