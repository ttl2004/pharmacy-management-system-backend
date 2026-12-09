import { Injectable } from '@nestjs/common';
import { Prisma, RecordStatus } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { containsPattern } from 'src/common/utils/like-pattern.util';

/** Bộ lọc dòng giá chung đã chuẩn hoá (mảng thật). */
export interface PriceRowsFilter {
  codes: string[];
  code?: string;
  name?: string;
  categoryIds: string[];
}

/** Một dòng trang Thiết lập giá = một đơn vị bán. */
export interface RawPriceRow {
  productUnitId: string;
  productId: string;
  unitId: string;
  code: string;
  name: string;
  unitName: string;
  factor: number;
  generalPrice: number;
}

/** Cho phép sửa giá chung nhiều bước trong một transaction. */
const TX_TIMEOUT_MS = 30_000;

/** Đọc dòng giá chung (`product_units.salePrice`) bằng SQL thô: một câu cho trang + một câu đếm. */
@Injectable()
export class PriceBookRowsRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(work, { timeout: TX_TIMEOUT_MS });
  }

  async findPage(filter: PriceRowsFilter, page: number, pageSize: number) {
    const base = this.rowsQuery(filter);
    const [items, [{ count }]] = await Promise.all([
      this.prisma.$queryRaw<RawPriceRow[]>(Prisma.sql`
        ${base} ORDER BY "code", "factor", "productUnitId" LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
      this.prisma.$queryRaw<{ count: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS "count" FROM (${base}) AS q`),
    ]);
    return { items, total: count };
  }

  /** Mọi dòng khớp bộ lọc, không phân trang. */
  findAll(filter: PriceRowsFilter): Promise<RawPriceRow[]> {
    return this.prisma.$queryRaw<RawPriceRow[]>(Prisma.sql`
      ${this.rowsQuery(filter)} ORDER BY "code", "factor", "productUnitId"`);
  }

  private rowsQuery(f: PriceRowsFilter): Prisma.Sql {
    const where: Prisma.Sql[] = [
      Prisma.sql`pu."isDeleted" = false AND pu."status" = 'ACTIVE'`,
      Prisma.sql`p."isDeleted" = false AND p."status" = 'ACTIVE'`,
    ];
    if (f.codes.length) where.push(Prisma.sql`lower(p."code") = ANY(${f.codes.map((c) => c.toLowerCase())}::text[])`);
    if (f.code) where.push(Prisma.sql`p."code" ILIKE ${containsPattern(f.code)}`);
    if (f.name) where.push(Prisma.sql`p."name" ILIKE ${containsPattern(f.name)}`);
    if (f.categoryIds.length) where.push(Prisma.sql`p."categoryId" = ANY(${f.categoryIds}::uuid[])`);

    return Prisma.sql`
      SELECT pu."id" AS "productUnitId", p."id" AS "productId", pu."unitId", p."code", p."name", u."name" AS "unitName",
             pu."conversionRate" AS "factor", pu."salePrice" AS "generalPrice"
      FROM "product_units" pu
      JOIN "products" p ON p."id" = pu."productId"
      JOIN "units" u ON u."id" = pu."unitId"
      WHERE ${Prisma.join(where, ' AND ')}`;
  }

  /** Dòng đơn vị bán đang hoạt động của (sản phẩm, đơn vị tính); null nếu đơn vị không thuộc hàng. */
  findProductUnit(productId: string, unitId: string, db: Prisma.TransactionClient = this.prisma) {
    return db.productUnit.findFirst({
      where: { productId, unitId, isDeleted: false, status: RecordStatus.ACTIVE },
      // Mã + tên sản phẩm cho nhãn và từ khoá tìm kiếm của nhật ký khi sửa giá chung.
      select: { id: true, salePrice: true, product: { select: { code: true, name: true } } },
    });
  }

  async setGeneralPrice(
    db: Prisma.TransactionClient,
    productUnitId: string,
    price: number,
    actorId: string,
  ): Promise<void> {
    await db.productUnit.update({
      where: { id: productUnitId },
      data: { salePrice: price, updatedAt: new Date(), updatedBy: actorId },
    });
  }
}
