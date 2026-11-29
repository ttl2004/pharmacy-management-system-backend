import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Drug, DrugSource, Prisma, RecordStatus } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { PrismaBaseRepository } from 'src/providers/abstract-base/repositories/prisma-base.repository';
import type { DrugSourceRecord } from '../drug-source.client';

/** 500 dòng × 25 tham số = 12.500 — xa giới hạn 65.535 tham số của một câu lệnh Postgres. */
export const UPSERT_BATCH_SIZE = 500;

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

/** Cả lần đồng bộ (tải nguồn + ghi) nằm trong một transaction để giữ khoá — mỗi lượt DB ~100 ms qua pooler. */
const SYNC_TX_TIMEOUT_MS = 120_000;
const SYNC_LOCK_KEY = 'drug-catalog-sync';

@Injectable()
export class DrugRepository extends PrismaBaseRepository<Drug> {
  constructor(prisma: PrismaService) {
    super(prisma, 'Drug');
  }

  /**
   * Chạy `work` trong một transaction giữ khoá đồng bộ (`pg_try_advisory_xact_lock`): đang có lần đồng bộ khác thì báo
   * lỗi ngay chứ không chờ, để hai snapshot không ghi đè nhau. Khoá theo transaction nên tự nhả khi xong hoặc lỗi.
   */
  withSyncLock<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>(
          Prisma.sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${SYNC_LOCK_KEY}, 0)) AS "locked"`,
        );
        if (!locked) {
          throw new ErrorException({
            code: ErrorCode.DRUG_SYNC_IN_PROGRESS,
            message: 'Đang có một lần đồng bộ danh mục thuốc khác chạy, thử lại sau',
          });
        }
        return work(tx);
      },
      { timeout: SYNC_TX_TIMEOUT_MS },
    );
  }

  /** Chỉ đếm thuốc DQG: thuốc MANUAL không do đồng bộ quản lý nên không tính vào mẫu số của rào 10%. */
  countActive(tx: Prisma.TransactionClient): Promise<number> {
    return tx.drug.count({ where: { source: DrugSource.DQG, status: RecordStatus.ACTIVE, isDeleted: false } });
  }

  /** Upsert theo `code`, chia lô. Mọi dòng có trong nguồn được ghi `syncedAt` của lần này và bật ACTIVE trở lại. */
  async upsertAll(
    tx: Prisma.TransactionClient,
    drugs: readonly DrugSourceRecord[],
    syncedAt: Date,
    actorId: string,
  ): Promise<number> {
    let upserted = 0;
    for (let start = 0; start < drugs.length; start += UPSERT_BATCH_SIZE) {
      upserted += await this.upsertBatch(tx, drugs.slice(start, start + UPSERT_BATCH_SIZE), syncedAt, actorId);
    }
    return upserted;
  }

  /** Thuốc ACTIVE không có trong lần đồng bộ này (`syncedAt` cũ hơn) — sẽ bị chuyển INACTIVE. */
  countStale(tx: Prisma.TransactionClient, syncedAt: Date): Promise<number> {
    return tx.drug.count({ where: this.staleWhere(syncedAt) });
  }

  /** Không xoá vì hàng hoá cũ vẫn trỏ tới. */
  async deactivateStale(tx: Prisma.TransactionClient, syncedAt: Date, actorId: string): Promise<number> {
    const { count } = await tx.drug.updateMany({
      where: this.staleWhere(syncedAt),
      data: { status: RecordStatus.INACTIVE, updatedAt: syncedAt, updatedBy: actorId },
    });
    return count;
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

  /** `id` tự cấp vì Prisma sinh uuid ở client, SQL thô không có. */
  private upsertBatch(
    tx: Prisma.TransactionClient,
    drugs: readonly DrugSourceRecord[],
    syncedAt: Date,
    actorId: string,
  ): Promise<number> {
    const rows = drugs.map(
      (drug) => Prisma.sql`(
        ${randomUUID()}::uuid, ${drug.code}, ${drug.name}, ${drug.drugGroup}, ${drug.specialControlType}, 'DQG'::"DrugSource",
        ${drug.isPrescription}, ${drug.registrationNumber}, ${drug.registeredAt}::date,
        ${drug.registrationExpiresAt}::date, ${drug.strength}, ${drug.ingredients}, ${drug.manufacturerName},
        ${drug.countryOfOrigin}, ${drug.packagingSpec}, ${drug.route}, ${drug.indications}, ${drug.contraindications},
        ${drug.storage}, ${drug.effects}, ${drug.sideEffects}, ${drug.warnings}, ${drug.dosage},
        ${syncedAt}, ${syncedAt}, ${actorId}::uuid
      )`,
    );

    return tx.$executeRaw`
      INSERT INTO "drugs" (
        "id", "code", "name", "drugGroup", "specialControlType", "source",
        "isPrescription", "registrationNumber", "registeredAt",
        "registrationExpiresAt", "strength", "ingredients", "manufacturerName",
        "countryOfOrigin", "packagingSpec", "route", "indications", "contraindications",
        "storage", "effects", "sideEffects", "warnings", "dosage",
        "syncedAt", "createdAt", "createdBy"
      )
      VALUES ${Prisma.join(rows)}
      ON CONFLICT ("code") DO UPDATE SET
        "name" = EXCLUDED."name",
        "drugGroup" = EXCLUDED."drugGroup",
        "specialControlType" = EXCLUDED."specialControlType",
        "isPrescription" = EXCLUDED."isPrescription",
        "registrationNumber" = EXCLUDED."registrationNumber",
        "registeredAt" = EXCLUDED."registeredAt",
        "registrationExpiresAt" = EXCLUDED."registrationExpiresAt",
        "strength" = EXCLUDED."strength",
        "ingredients" = EXCLUDED."ingredients",
        "manufacturerName" = EXCLUDED."manufacturerName",
        "countryOfOrigin" = EXCLUDED."countryOfOrigin",
        "packagingSpec" = EXCLUDED."packagingSpec",
        "route" = EXCLUDED."route",
        "indications" = EXCLUDED."indications",
        "contraindications" = EXCLUDED."contraindications",
        "storage" = EXCLUDED."storage",
        "effects" = EXCLUDED."effects",
        "sideEffects" = EXCLUDED."sideEffects",
        "warnings" = EXCLUDED."warnings",
        "dosage" = EXCLUDED."dosage",
        "status" = 'ACTIVE',
        "syncedAt" = EXCLUDED."syncedAt",
        "updatedAt" = EXCLUDED."syncedAt",
        "updatedBy" = EXCLUDED."createdBy"
      WHERE "drugs"."source" = 'DQG'
    `;
  }
}
