import { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/common/databases/prisma.service';
import { todayInVietnam } from 'src/common/utils/date-only.util';
import { containsPattern } from 'src/common/utils/like-pattern.util';

export interface SuggestedDrugRow {
  productId: string;
  name: string;
  ingredients: string;
  unit: string;
  qtyOnHand: number;
}

/**
 * Hàng thuốc còn bán được có hoạt chất khớp, để AI đề xuất bán. Tồn bán được tính như danh sách hàng chi nhánh (lô
 * AVAILABLE, hạn sau hôm nay giờ Việt Nam, trừ giữ chỗ) để thẻ ở FE khớp với câu trả lời. Loại thuốc kê đơn / kiểm
 * soát theo đúng quy tắc POS, và loại hàng chứa bất kỳ hoạt chất nào cần tránh (kể cả hàng phối hợp). Chuỗi hoạt chất
 * ngắn xếp trước để đơn chất đứng trên thuốc phối hợp. `branchId` null = cả chuỗi.
 */
export function querySuggestedDrugs(
  prisma: PrismaService,
  filter: { ingredient: string; avoid: string[]; branchId: string | null; limit: number },
): Promise<SuggestedDrugRow[]> {
  const { ingredient, avoid, branchId, limit } = filter;
  const inBranch = branchId ? Prisma.sql`AND b."branchId" = ${branchId}::uuid` : Prisma.empty;
  const notAvoided = avoid.length
    ? Prisma.join(
        avoid.map((name) => Prisma.sql`AND f_unaccent(d."ingredients") NOT ILIKE f_unaccent(${containsPattern(name)})`),
        ' ',
      )
    : Prisma.empty;
  return prisma.$queryRaw<SuggestedDrugRow[]>(Prisma.sql`
    SELECT p."id" AS "productId", p."name", d."ingredients", u."name" AS "unit", st."qty"::int AS "qtyOnHand"
    FROM "products" p
    JOIN "drugs" d ON d."id" = p."drugId"
    JOIN "units" u ON u."id" = p."baseUnitId"
    JOIN LATERAL (
      SELECT SUM(b."quantityOnHand" - b."reservedQuantity") AS "qty"
      FROM "stock_batches" b
      WHERE b."productId" = p."id" AND b."isDeleted" = false AND b."status" = 'AVAILABLE'
        AND b."expiryDate" > ${todayInVietnam()}::date ${inBranch}
    ) st ON st."qty" > 0
    WHERE p."isDeleted" = false AND p."status" = 'ACTIVE' AND p."type"::text = 'DRUG'
      AND p."isControlled" = false AND d."specialControlType" = 0
      AND p."requiresPrescription" = false AND NOT (d."source"::text = 'MANUAL' AND d."isPrescription")
      AND f_unaccent(d."ingredients") ILIKE f_unaccent(${containsPattern(ingredient)}) ${notAvoided}
    ORDER BY length(d."ingredients"), st."qty" DESC, p."name", p."id"
    LIMIT ${limit}`);
}
