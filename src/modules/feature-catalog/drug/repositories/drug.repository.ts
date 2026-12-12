import { Injectable } from '@nestjs/common';
import { Drug, DrugSource, Prisma, RecordStatus } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { containsPattern } from 'src/common/utils/like-pattern.util';
import { PrismaBaseRepository } from 'src/providers/abstract-base/repositories/prisma-base.repository';

import type { DrugLeafletLevel } from '../dtos/drug.query';
import type { DrugPackagingRow, LatestExtractedRow } from '../drug-leaflet-view';

export type LeafletPageFilter = { status?: RecordStatus; isPrescription?: boolean; source?: DrugSource };

/** Bộ lọc/sắp xếp danh sách thuốc khi phải tính cấp độ HDSD bằng SQL. */
export interface LeafletPageQuery {
  filter: LeafletPageFilter;
  search?: string;
  searchFields: readonly string[];
  /** Chuỗi `field:dir[,field:dir]` như `sort` của danh sách. */
  sort: string;
  page: number;
  limit: number;
  priority: boolean;
  levels?: readonly DrugLeafletLevel[];
}

const LEVEL_RANK: Record<DrugLeafletLevel, number> = { EXTRACTED: 0, ATTACHED: 1, NONE: 2 };

/** Version có `finalFields` thật (không phải SQL NULL hay JSON `null`). */
const EXTRACTED_VERSION = Prisma.sql`v."finalFields" IS NOT NULL AND jsonb_typeof(v."finalFields") <> 'null'`;

/** Hàng hoá bị đồng bộ bật cờ kiểm soát (D3). */
export interface ControlledChange {
  id: string;
  code: string;
}

/** Hàng hoá bị đồng bộ sửa cờ kê đơn. */
export interface PrescriptionChange {
  id: string;
  code: string;
  before: boolean;
  after: boolean;
}

@Injectable()
export class DrugRepository extends PrismaBaseRepository<Drug> {
  constructor(prisma: PrismaService) {
    super(prisma, 'Drug');
  }

  /** Chỉ đếm thuốc DQG: thuốc MANUAL không do đồng bộ quản lý nên không tính vào mẫu số của rào 10%. */
  countActive(tx: Prisma.TransactionClient): Promise<number> {
    return tx.drug.count({ where: { source: DrugSource.DQG, status: RecordStatus.ACTIVE, isDeleted: false } });
  }

  /** Thuốc ACTIVE không có trong lần đồng bộ này (`syncedAt` cũ hơn) — sẽ bị chuyển INACTIVE. */
  countStale(tx: Prisma.TransactionClient, syncedAt: Date): Promise<number> {
    return tx.drug.count({ where: this.staleWhere(syncedAt) });
  }

  /** Không xoá vì hàng hoá cũ vẫn trỏ tới. */
  async deactivateStale(
    tx: Prisma.TransactionClient,
    syncedAt: Date,
    actorId: string,
  ): Promise<{ id: string; code: string }[]> {
    // Có rào 10% nên danh sách tối đa vài nghìn dòng; lấy trước rồi cập nhật theo id để biết chính xác thuốc nào bị đổi.
    const stale = await tx.drug.findMany({ where: this.staleWhere(syncedAt), select: { id: true, code: true } });
    if (!stale.length) return [];
    await tx.drug.updateMany({
      where: { id: { in: stale.map((d) => d.id) } },
      data: { status: RecordStatus.INACTIVE, updatedAt: syncedAt, updatedBy: actorId },
    });
    return stale;
  }

  /**
   * Cờ kê đơn của hàng hoá luôn theo danh mục: nguồn đổi phân loại thì mọi hàng đang trỏ tới thuốc đó đổi theo.
   * Một câu `UPDATE … RETURNING` — trả từng hàng đã sửa (cờ cũ luôn là phủ định cờ mới vì chỉ sửa hàng lệch) để
   * ghi nhật ký mà không phải đọc lại. Chỉ áp cho sản phẩm gắn thuốc DQG (thuốc MANUAL do nhân viên quyết định).
   */
  syncProductPrescription(
    tx: Prisma.TransactionClient,
    syncedAt: Date,
    actorId: string,
  ): Promise<PrescriptionChange[]> {
    return tx.$queryRaw<PrescriptionChange[]>`
      UPDATE "products" p
      SET "requiresPrescription" = d."isPrescription", "updatedAt" = ${syncedAt}, "updatedBy" = ${actorId}::uuid
      FROM "drugs" d
      WHERE p."drugId" = d."id" AND d."source" = 'DQG' AND p."isDeleted" = false
        AND p."requiresPrescription" <> d."isPrescription"
      RETURNING p."id" AS "id", p."code" AS "code", NOT d."isPrescription" AS "before", d."isPrescription" AS "after"`;
  }

  /**
   * D3: thuốc có `specialControlType > 0` trong danh mục → hàng hoá đang trỏ tới nó (chưa xoá) bật cờ kiểm soát. CHỈ bật, không
   * bao giờ tự tắt khi `specialControlType` về 0 (cờ khi đó do dược sĩ quyết). Trả id/mã các hàng vừa đổi để ghi nhật ký.
   */
  syncProductControlled(tx: Prisma.TransactionClient, syncedAt: Date, actorId: string): Promise<ControlledChange[]> {
    return tx.$queryRaw<ControlledChange[]>`
      UPDATE "products" p
      SET "isControlled" = true, "updatedAt" = ${syncedAt}, "updatedBy" = ${actorId}::uuid
      FROM "drugs" d
      WHERE p."drugId" = d."id" AND d."source" = 'DQG' AND p."isDeleted" = false AND p."isControlled" = false
        AND d."specialControlType" > 0
      RETURNING p."id" AS "id", p."code" AS "code"`;
  }

  private staleWhere(syncedAt: Date): Prisma.DrugWhereInput {
    // Chỉ thuốc DQG: thuốc MANUAL không có trong nguồn nên không bao giờ bị coi là "cũ".
    return { source: DrugSource.DQG, status: RecordStatus.ACTIVE, isDeleted: false, syncedAt: { not: syncedAt } };
  }

  /**
   * Trang thuốc khi sắp/lọc theo cấp độ HDSD — Prisma `orderBy` không biểu diễn được cột phụ trợ cho `(leafletLevel, name, id)`.
   * Cấp độ đọc từ cột `drugs."leafletLevel"` (trigger trên `drug_leaflet_versions` duy trì; index partial
   * `drugs_leaflet_level_name_idx`) nên không phải tính EXISTS cho từng thuốc.
   * Trả id đã xếp đúng thứ tự của trang + tổng; dữ liệu đầy đủ của các id này đọc sau.
   */
  async findLeafletPageIds(query: LeafletPageQuery): Promise<{ ids: string[]; total: number }> {
    const level = Prisma.sql`d."leafletLevel"`;

    const conditions: Prisma.Sql[] = [Prisma.sql`d."isDeleted" = false`];
    const { filter } = query;
    if (filter.status) conditions.push(Prisma.sql`d."status" = ${filter.status}::"RecordStatus"`);
    if (filter.isPrescription !== undefined) conditions.push(Prisma.sql`d."isPrescription" = ${filter.isPrescription}`);
    if (filter.source) conditions.push(Prisma.sql`d."source" = ${filter.source}::"DrugSource"`);

    const searchColumns = query.search ? query.searchFields.filter((field) => this.textColumnNames.has(field)) : [];
    if (query.search && searchColumns.length) {
      const pattern = containsPattern(query.search);
      conditions.push(
        Prisma.sql`(${Prisma.join(
          searchColumns.map((column) => Prisma.sql`d.${Prisma.raw(`"${column}"`)} ILIKE ${pattern}`),
          ' OR ',
        )})`,
      );
    }

    if (query.levels?.length) {
      const ranks = query.levels.map((item) => LEVEL_RANK[item]);
      conditions.push(Prisma.sql`d."leafletLevel" IN (${Prisma.join(ranks)})`);
    }
    const where = Prisma.join(conditions, ' AND ');

    const order: Prisma.Sql[] = [];
    if (query.priority) order.push(level);
    for (const clause of this.toOrder(query.sort)) {
      const [field, direction] = Object.entries(clause)[0];
      order.push(Prisma.sql`d.${Prisma.raw(`"${field}"`)} ${Prisma.raw(direction === 'asc' ? 'ASC' : 'DESC')}`);
    }
    order.push(Prisma.sql`d."id" ASC`);

    const [rows, counts] = await Promise.all([
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT d."id" AS "id" FROM "drugs" d WHERE ${where}
        ORDER BY ${Prisma.join(order)}
        LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`,
      this.prisma.$queryRaw<{ total: bigint }[]>`SELECT COUNT(*) AS "total" FROM "drugs" d WHERE ${where}`,
    ]);
    return { ids: rows.map((row) => row.id), total: Number(counts[0]?.total ?? 0) };
  }

  /** Đọc thuốc theo id (kèm quan hệ) và trả đúng thứ tự `ids`. */
  async findManyByIds(ids: string[], relations?: Prisma.DrugInclude): Promise<Drug[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.drug.findMany({ where: { id: { in: ids } }, include: relations });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => (byId.has(id) ? [this.toPlain(byId.get(id))] : []));
  }

  /** Đơn vị tính của các thuốc trong trang (không đọc cả bảng). */
  findPackagings(drugIds: string[]): Promise<DrugPackagingRow[]> {
    if (!drugIds.length) return Promise.resolve([]);
    return this.prisma.drugPackaging.findMany({
      where: { drugId: { in: drugIds } },
      orderBy: [{ drugId: 'asc' }, { position: 'asc' }],
      select: {
        drugId: true,
        position: true,
        nationalUnitCode: true,
        gtin: true,
        nationalUnit: { select: { name: true } },
      },
    });
  }

  /** Với các thuốc của trang: version CAO NHẤT có `finalFields` (`DISTINCT ON`); chỉ chạm các `drugId` truyền vào. */
  findLatestExtracted(drugIds: string[]): Promise<LatestExtractedRow[]> {
    if (!drugIds.length) return Promise.resolve([]);
    return this.prisma.$queryRaw<LatestExtractedRow[]>`
      SELECT DISTINCT ON (v."drugId") v."drugId" AS "drugId", v."version" AS "version",
             v."attachedAt" AS "attachedAt", v."finalFields" AS "finalFields"
      FROM "drug_leaflet_versions" v
      WHERE v."drugId" = ANY(${drugIds}::uuid[]) AND ${EXTRACTED_VERSION}
      ORDER BY v."drugId", v."version" DESC NULLS LAST`;
  }
}
