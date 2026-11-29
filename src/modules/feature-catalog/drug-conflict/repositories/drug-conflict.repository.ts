import { Injectable } from '@nestjs/common';
import { DrugConflictStatus, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';

const DRUG_BRIEF = {
  select: { id: true, code: true, name: true, registrationNumber: true, strength: true, manufacturerName: true },
} as const;

@Injectable()
export class DrugConflictRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findPage(where: Prisma.DrugFieldConflictWhereInput, skip: number, take: number) {
    const [hits, total] = await Promise.all([
      this.prisma.drugFieldConflict.findMany({
        where,
        include: { drug: DRUG_BRIEF },
        orderBy: [{ detectedAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
      }),
      this.prisma.drugFieldConflict.count({ where }),
    ]);
    return { hits, total };
  }

  countPending(): Promise<number> {
    return this.prisma.drugFieldConflict.count({ where: { status: DrugConflictStatus.PENDING } });
  }

  /** Các dòng còn PENDING theo id (đọc trong transaction sau khi đã giữ khoá thuốc). */
  findPendingByIds(tx: Prisma.TransactionClient, ids: string[]) {
    return tx.drugFieldConflict.findMany({
      where: { id: { in: ids }, status: DrugConflictStatus.PENDING },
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
