import { Injectable } from '@nestjs/common';
import { DrugConflictStatus, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';

const DRUG_BRIEF = {
  select: { id: true, code: true, name: true, registrationNumber: true, strength: true, manufacturerName: true },
} as const;

@Injectable()
export class DrugConflictRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** `runId`: kèm cờ `isNew` của đợt; sắp PENDING trước, rồi mới phát hiện trước, rồi mới nhất. */
  async findPage(where: Prisma.DrugFieldConflictWhereInput, skip: number, take: number, runId?: string) {
    const [hits, total] = await Promise.all([
      this.prisma.drugFieldConflict.findMany({
        where,
        include: {
          drug: DRUG_BRIEF,
          ...(runId ? { runSnapshots: { where: { runId }, select: { isNew: true } } } : {}),
        },
        orderBy: [{ detectedAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
      }),
      this.prisma.drugFieldConflict.count({ where }),
    ]);
    return { hits, total };
  }

  /**
   * Trang xung đột của một đợt theo thứ tự PENDING → isNew → detectedAt DESC (cần SQL vì sắp theo bảng chụp).
   * JOIN bảng chụp + phân trang + đếm tổng ở DB, không nạp danh sách id về app.
   */
  async findRunPage(
    runId: string,
    filter: { status?: DrugConflictStatus; field?: string; search?: string },
    skip: number,
    take: number,
  ) {
    const conds = [Prisma.sql`s."runId" = ${runId}::uuid`];
    if (filter.status) conds.push(Prisma.sql`c."status" = ${filter.status}::"DrugConflictStatus"`);
    if (filter.field) conds.push(Prisma.sql`c."field" = ${filter.field}`);
    if (filter.search) {
      // Thoát ký tự đại diện của LIKE để khớp như `contains` của Prisma.
      const like = `%${filter.search.replace(/[\\%_]/g, '\\$&')}%`;
      conds.push(
        Prisma.sql`(d."name" ILIKE ${like} OR d."code" ILIKE ${like} OR d."registrationNumber" ILIKE ${like})`,
      );
    }
    const whereSql = Prisma.join(conds, ' AND ');
    const [ordered, counted] = await Promise.all([
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT c."id" FROM "drug_field_conflicts" c
        JOIN "drug_sync_run_conflicts" s ON s."conflictId" = c."id"
        JOIN "drugs" d ON d."id" = c."drugId"
        WHERE ${whereSql}
        ORDER BY (c."status" = 'PENDING') DESC, s."isNew" DESC, c."detectedAt" DESC, c."id" ASC
        OFFSET ${skip} LIMIT ${take}`,
      this.prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS "n" FROM "drug_field_conflicts" c
        JOIN "drug_sync_run_conflicts" s ON s."conflictId" = c."id"
        JOIN "drugs" d ON d."id" = c."drugId"
        WHERE ${whereSql}`,
    ]);
    const total = Number(counted[0]?.n ?? 0);
    const rows = ordered.length
      ? await this.prisma.drugFieldConflict.findMany({
          where: { id: { in: ordered.map((r) => r.id) } },
          include: { drug: DRUG_BRIEF, runSnapshots: { where: { runId }, select: { isNew: true } } },
        })
      : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    return { hits: ordered.map((r) => byId.get(r.id)!).filter(Boolean), total };
  }

  countPending(): Promise<number> {
    return this.prisma.drugFieldConflict.count({ where: { status: DrugConflictStatus.PENDING } });
  }

  /** Các dòng còn PENDING theo id và thuộc bảng chụp của đợt `runId` (đọc trong transaction sau khi đã giữ khoá thuốc). */
  findPendingByIds(tx: Prisma.TransactionClient, ids: string[], runId: string) {
    return tx.drugFieldConflict.findMany({
      where: { id: { in: ids }, status: DrugConflictStatus.PENDING, runSnapshots: { some: { runId } } },
      include: { drug: DRUG_BRIEF },
    });
  }

  /** Chỉ cần drugId để lấy khoá, chưa lọc trạng thái (trạng thái đọc lại sau khi giữ khoá). */
  async findDrugIds(ids: string[]): Promise<string[]> {
    const rows = await this.prisma.drugFieldConflict.findMany({ where: { id: { in: ids } }, select: { drugId: true } });
    return [...new Set(rows.map((row) => row.drugId))];
  }

  updateDrugColumn(tx: Prisma.TransactionClient, drugId: string, data: Prisma.DrugUpdateInput) {
    return tx.drug.update({ where: { id: drugId }, data });
  }

  markResolved(
    tx: Prisma.TransactionClient,
    id: string,
    status: DrugConflictStatus,
    resolvedAt: Date,
    resolvedBy: string,
  ) {
    return tx.drugFieldConflict.update({ where: { id }, data: { status, resolvedAt, resolvedBy } });
  }

  /** Cờ kê đơn của hàng hoá gắn thuốc DQG theo thuốc (cùng luật `syncProductPrescription`, giới hạn theo thuốc). */
  async syncProductPrescription(tx: Prisma.TransactionClient, drugId: string, at: Date, actorId: string) {
    return tx.$executeRaw`
      UPDATE "products" p
      SET "requiresPrescription" = d."isPrescription", "updatedAt" = ${at}, "updatedBy" = ${actorId}::uuid
      FROM "drugs" d
      WHERE d."id" = ${drugId}::uuid AND p."drugId" = d."id" AND d."source" = 'DQG' AND p."isDeleted" = false
        AND p."requiresPrescription" <> d."isPrescription"`;
  }

  /** Chỉ bật cờ kiểm soát (không tự tắt) - cùng luật `syncProductControlled`, giới hạn theo thuốc. */
  async syncProductControlled(tx: Prisma.TransactionClient, drugId: string, at: Date, actorId: string) {
    return tx.$executeRaw`
      UPDATE "products" p
      SET "isControlled" = true, "updatedAt" = ${at}, "updatedBy" = ${actorId}::uuid
      FROM "drugs" d
      WHERE d."id" = ${drugId}::uuid AND p."drugId" = d."id" AND d."source" = 'DQG' AND p."isDeleted" = false
        AND p."isControlled" = false AND d."specialControlType" > 0`;
  }
}
