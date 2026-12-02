import { Injectable } from '@nestjs/common';
import { Prisma, RecordStatus } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { containsPattern } from 'src/common/utils/like-pattern.util';

/** Cột được phép sắp xếp -> biểu thức SQL cố định (không bao giờ ghép chuỗi người dùng vào SQL). */
const SORT_COLUMNS: Record<string, string> = {
  code: 't."code"',
  name: 't."name"',
  createdAt: 't."createdAt"',
  totalSales: 't."totalSales"',
  totalSalesNet: 't."totalSales"',
};

export interface CustomerListParams {
  /** Chỉ lấy khách đã liên kết chi nhánh này và chỉ tính đơn của chi nhánh này; `undefined` = toàn chuỗi. */
  branchId?: string;
  ids?: string[];
  keyword?: string;
  /** Id nhóm, hoặc 'none' = chưa có nhóm (chỉ có nghĩa khi có `branchId`). */
  groupId?: string;
  status?: RecordStatus;
  createdBy?: string;
  createdFrom?: string;
  createdTo?: string;
  /** "field:asc|desc" */
  sort?: string;
  page: number;
  pageSize: number;
}

export interface CustomerTotalsRow {
  id: string;
  totalSales: number;
  lastTransactionAt: Date | null;
}

export interface CustomerListResult {
  rows: CustomerTotalsRow[];
  total: number;
  summary: { totalSales: number };
}

/**
 * Danh sách khách kèm Tổng bán gom bằng SQL: Prisma không `orderBy`/lọc theo tổng của quan hệ.
 * Tổng bán = tổng `orders.totalAmount` của đơn COMPLETED (chưa xoá); có `branchId` thì chỉ tính đơn ở chi nhánh đó
 * và chỉ liệt kê khách đã có dòng `customer_branches` ở chi nhánh đó.
 */
@Injectable()
export class CustomerListWithTotalsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findPage(p: CustomerListParams): Promise<CustomerListResult> {
    const base = this.buildBase(p);
    const order = this.buildOrder(p);
    const offset = (p.page - 1) * p.pageSize;

    const [rows, agg] = await Promise.all([
      this.prisma.$queryRaw<{ id: string; totalSales: bigint; lastTransactionAt: Date | null }[]>(
        Prisma.sql`${base} SELECT t."id", t."totalSales", t."lastTransactionAt" FROM base t ${order} LIMIT ${p.pageSize} OFFSET ${offset}`,
      ),
      this.prisma.$queryRaw<{ total: bigint; sales: bigint | null }[]>(
        Prisma.sql`${base} SELECT COUNT(*)::bigint AS total, SUM(t."totalSales")::bigint AS sales FROM base t`,
      ),
    ]);

    return {
      rows: rows.map((r) => ({ id: r.id, totalSales: Number(r.totalSales), lastTransactionAt: r.lastTransactionAt })),
      total: Number(agg[0]?.total ?? 0),
      summary: { totalSales: Number(agg[0]?.sales ?? 0) },
    };
  }

  /** CTE `base`: mỗi khách chưa xoá khớp các điều kiện lọc + cột tổng bán. */
  private buildBase(p: CustomerListParams): Prisma.Sql {
    const orderBranch = p.branchId ? Prisma.sql`AND o."branchId" = ${p.branchId}::uuid` : Prisma.empty;
    const branchJoin = p.branchId
      ? Prisma.sql`JOIN "customer_branches" cb ON cb."customerId" = c."id" AND cb."branchId" = ${p.branchId}::uuid`
      : Prisma.empty;

    const conds: Prisma.Sql[] = [Prisma.sql`c."isDeleted" = false`];
    if (p.ids) conds.push(Prisma.sql`c."id" = ANY(${p.ids}::uuid[])`);
    if (p.status) conds.push(Prisma.sql`c."status"::text = ${p.status}`);
    if (p.createdBy) conds.push(Prisma.sql`c."createdBy" = ${p.createdBy}::uuid`);
    const createdDate = Prisma.sql`(c."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;
    if (p.createdFrom) conds.push(Prisma.sql`${createdDate} >= ${p.createdFrom}::date`);
    if (p.createdTo) conds.push(Prisma.sql`${createdDate} <= ${p.createdTo}::date`);
    if (p.keyword) {
      const pattern = containsPattern(p.keyword);
      conds.push(Prisma.sql`(c."code" ILIKE ${pattern} OR c."name" ILIKE ${pattern} OR c."phone" ILIKE ${pattern})`);
    }
    // Nhóm thuộc đúng một chi nhánh nên lọc theo id nhóm không cần biết chi nhánh; 'none' chỉ có nghĩa khi đã chọn chi nhánh.
    if (p.groupId === 'none') {
      if (p.branchId) conds.push(Prisma.sql`cb."groupId" IS NULL`);
    } else if (p.groupId) {
      conds.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "customer_branches" g WHERE g."customerId" = c."id" AND g."groupId" = ${p.groupId}::uuid)`,
      );
    }

    return Prisma.sql`WITH sales AS (
        SELECT o."customerId" AS cid, SUM(o."totalAmount")::bigint AS amt, MAX(COALESCE(o."completedAt", o."createdAt")) AS last_at
        FROM "orders" o
        WHERE o."status" = 'COMPLETED' AND o."isDeleted" = false AND o."customerId" IS NOT NULL ${orderBranch}
        GROUP BY o."customerId"
      ), base AS (
        SELECT c."id", c."code", c."name", c."createdAt",
               COALESCE(s.amt, 0)::bigint AS "totalSales",
               s.last_at AS "lastTransactionAt"
        FROM "customers" c
        ${branchJoin}
        LEFT JOIN sales s ON s.cid = c."id"
        WHERE ${Prisma.join(conds, ' AND ')}
      )`;
  }

  /** `field:dir` -> ORDER BY từ whitelist; sai -> createdAt desc. Luôn thêm id để ổn định trang. */
  private buildOrder(p: CustomerListParams): Prisma.Sql {
    const [field, dir] = (p.sort ?? '').split(':');
    // hasOwn: chặn khoá kế thừa như `constructor`/`__proto__` (tra thẳng sẽ ra hàm/đối tượng, không phải tên cột).
    const column = Object.hasOwn(SORT_COLUMNS, field) ? SORT_COLUMNS[field] : undefined;
    if (!column) return Prisma.sql`ORDER BY t."createdAt" DESC, t."id"`;
    const direction = dir?.toLowerCase() === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
    return Prisma.sql`ORDER BY ${Prisma.raw(column)} ${direction}, t."id"`;
  }
}
