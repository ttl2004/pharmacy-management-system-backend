import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { quickSearch } from 'src/common/databases/sql/product-filter.sql';
import { availableQtySql, availableValueSql, lastPurchaseSql } from 'src/common/databases/sql/stock-cost.sql';
import { escapeLike } from 'src/common/utils/like-pattern.util';
import type { BranchProductSearchScope } from '../dtos/branch-product-search.dto';

/** Một hàng của ô gợi ý / dòng Excel (chưa che giá vốn — service quyết định). */
export interface ProductHitRow {
  id: string;
  code: string;
  name: string;
  barcode: string | null;
  /** Thuốc Dược Quốc gia được liên kết; null với hàng không phải thuốc hoặc chưa liên kết. */
  drugId: string | null;
  registrationNumber: string | null;
  image: string | null;
  type: string;
  status: string;
  unit: { id: string; code: string; name: string };
  /** Tồn trong phạm vi (chi nhánh, hoặc cả chuỗi khi `branchId` null). */
  qtyOnHand: number;
  /** Có ít nhất một lô (chưa xoá, kể cả tồn 0) trong phạm vi. */
  hasLot: boolean;
  /** Giá vốn đơn vị gốc; null = không còn lô AVAILABLE có tồn. */
  avgCost: number | null;
}

export interface ResolveRow extends ProductHitRow {
  /** Mã người dùng gửi (đã trim) khớp với hàng này. */
  inputCode: string;
  matchedBy: 'code' | 'barcode';
}

interface RawHit {
  id: string;
  code: string;
  name: string;
  barcode: string | null;
  drugId: string | null;
  registrationNumber: string | null;
  image: string | null;
  type: string;
  status: string;
  unitId: string;
  unitCode: string;
  unitName: string;
  onHand: bigint;
  lots: number;
  avgCost: number | null;
}

/** Cột chọn chung + LATERAL gộp lô của hàng trong phạm vi (chi nhánh, hoặc cả chuỗi khi `branchId` null). */
const hitColumns = Prisma.sql`
  p."id", p."code", p."name", p."barcode", p."drugId", d."registrationNumber", p."imageUrls"[1] AS "image",
  p."type"::text AS "type", p."status"::text AS "status",
  u."id" AS "unitId", u."code" AS "unitCode", u."name" AS "unitName",
  COALESCE(st."onHand", 0)::bigint AS "onHand", COALESCE(st."lots", 0)::int AS "lots",
  ROUND(st."avgBase")::float8 AS "avgCost"`;

const hitJoins = (branchId: string | null) => Prisma.sql`
  LEFT JOIN "drugs" d ON d."id" = p."drugId"
  JOIN "units" u ON u."id" = p."baseUnitId"
  LEFT JOIN LATERAL (
    SELECT SUM(b."quantityOnHand")::bigint AS "onHand", COUNT(*)::int AS "lots",
           ${availableValueSql('b')} / NULLIF(${availableQtySql('b')}, 0) AS "avgBase"
    FROM "stock_batches" b
    WHERE b."productId" = p."id" AND b."isDeleted" = false
      ${branchId ? Prisma.sql`AND b."branchId" = ${branchId}::uuid` : Prisma.empty}
  ) st ON true`;

const toHit = (r: RawHit): ProductHitRow => ({
  id: r.id,
  code: r.code,
  name: r.name,
  barcode: r.barcode,
  drugId: r.drugId,
  registrationNumber: r.registrationNumber,
  image: r.image,
  type: r.type,
  status: r.status,
  unit: { id: r.unitId, code: r.unitCode, name: r.unitName },
  qtyOnHand: Number(r.onHand),
  hasLot: r.lots > 0,
  avgCost: r.avgCost,
});

/**
 * Tìm hàng cho ô gợi ý và tra nhiều mã cho Excel của các màn soạn phiếu kho. Mỗi lần là MỘT câu SQL: bộ lọc chữ dùng
 * lại `quickSearch` của danh sách hàng hoá (mã, tên, mã vạch hàng + đơn vị, số đăng ký), tồn/giá vốn gộp bằng LATERAL
 * trên `stock_batches` (index `branchId, productId, expiryDate`), phạm vi lô là điều kiện trên chính phép gộp đó.
 */
@Injectable()
export class BranchProductSearchRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Tối đa `limit` hàng ĐANG KINH DOANH, khớp từ khoá + phạm vi; mã/mã vạch (hàng và đơn vị bán) trùng khít xếp trước, rồi tiền tố, rồi tên. */
  async search(f: {
    q: string;
    branchId: string | null;
    scope: BranchProductSearchScope;
    limit: number;
  }): Promise<ProductHitRow[]> {
    const where: Prisma.Sql[] = [Prisma.sql`p."isDeleted" = false`, Prisma.sql`p."status" = 'ACTIVE'`];
    if (f.q) where.push(quickSearch(f.q, 'code_name'));
    if (f.scope === 'branch-known') where.push(Prisma.sql`st."lots" > 0`);
    if (f.scope === 'branch-in-stock') where.push(Prisma.sql`st."onHand" > 0`);
    const prefix = `${escapeLike(f.q)}%`;
    const rank = f.q
      ? Prisma.sql`CASE
          WHEN lower(p."code") = lower(${f.q}) OR p."barcode" = ${f.q}
            OR EXISTS (SELECT 1 FROM "product_units" pu
                       WHERE pu."productId" = p."id" AND pu."isDeleted" = false AND pu."barcode" = ${f.q}) THEN 0
          WHEN p."code" ILIKE ${prefix} THEN 1
          WHEN f_unaccent(p."name") ILIKE f_unaccent(${prefix}) THEN 2
          ELSE 3 END`
      : Prisma.sql`0::int`;
    const rows = await this.prisma.$queryRaw<RawHit[]>(Prisma.sql`
      SELECT ${hitColumns}
      FROM "products" p
      ${hitJoins(f.branchId)}
      WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY ${rank}, p."name", p."id"
      LIMIT ${f.limit}`);
    return rows.map(toHit);
  }

  /** Giá nhập cuối (đơn vị gốc, làm tròn đồng) của các hàng; `branchId` null = cả chuỗi. */
  async findLastPurchase(branchId: string | null, productIds: string[]): Promise<Map<string, number>> {
    if (!productIds.length) return new Map();
    const rows = await this.prisma.$queryRaw<{ productId: string; cost: number }[]>(Prisma.sql`
      SELECT lp."productId", ROUND(lp."netBase")::float8 AS "cost"
      FROM (${lastPurchaseSql({ branchId: branchId ?? 'ALL', productIds })}) lp`);
    return new Map(rows.map((r) => [r.productId, r.cost]));
  }

  /**
   * Khớp từng mã với hàng chưa xoá: MÃ HÀNG trước (không phân biệt hoa thường, trùng thì ưu tiên đúng hoa thường),
   * mã nào chưa khớp mới thử MÃ VẠCH (hàng, rồi đơn vị bán). Mỗi mã nhiều nhất một hàng; mã không khớp không có dòng.
   * Gồm cả hàng ngừng kinh doanh (service gắn trạng thái `inactive`).
   */
  async resolve(codes: string[], branchId: string | null): Promise<ResolveRow[]> {
    if (!codes.length) return [];
    const rows = await this.prisma.$queryRaw<(RawHit & { inputCode: string; matchedBy: 'code' | 'barcode' })[]>(
      Prisma.sql`
      WITH keys AS (SELECT k."code" FROM unnest(${codes}::text[]) AS k("code")),
      by_code AS (
        SELECT DISTINCT ON (k."code") k."code", p."id", 'code'::text AS "matchedBy"
        FROM keys k JOIN "products" p ON lower(p."code") = lower(k."code") AND p."isDeleted" = false
        ORDER BY k."code", (p."code" = k."code") DESC, p."id"),
      by_barcode AS (
        SELECT DISTINCT ON (x."code") x."code", x."id", 'barcode'::text AS "matchedBy"
        FROM (
          SELECT k."code", p."id", 0 AS "pri"
          FROM keys k JOIN "products" p ON p."barcode" = k."code" AND p."isDeleted" = false
          WHERE NOT EXISTS (SELECT 1 FROM by_code c WHERE c."code" = k."code")
          UNION ALL
          SELECT k."code", p."id", 1 AS "pri"
          FROM keys k
          JOIN "product_units" pu ON pu."barcode" = k."code" AND pu."isDeleted" = false
          JOIN "products" p ON p."id" = pu."productId" AND p."isDeleted" = false
          WHERE NOT EXISTS (SELECT 1 FROM by_code c WHERE c."code" = k."code")
        ) x
        ORDER BY x."code", x."pri", x."id"),
      m AS (SELECT * FROM by_code UNION ALL SELECT * FROM by_barcode)
      SELECT m."code" AS "inputCode", m."matchedBy", ${hitColumns}
      FROM m
      JOIN "products" p ON p."id" = m."id"
      ${hitJoins(branchId)}`,
    );
    return rows.map((r) => ({ ...toHit(r), inputCode: r.inputCode, matchedBy: r.matchedBy }));
  }
}
