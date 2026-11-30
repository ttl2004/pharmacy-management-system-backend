import { Injectable } from '@nestjs/common';
import { Drug, DrugSource, Prisma, RecordStatus } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { PrismaBaseRepository } from 'src/providers/abstract-base/repositories/prisma-base.repository';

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
}
