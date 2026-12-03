import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { DrugSyncRun, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { SYSTEM_ACTOR_ID } from 'src/common/constants/app.constant';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { AuditActor, jobActor } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import type { AuditEntry } from 'src/providers/audit-log/audit-log.types';
import { normalizeRegistration } from '../drug-leaflet/registration-duplicate.checker';
import type { MappedDrugColumns, StagedDrug } from './drug-sync.mapper';
import { RunInterruptedError, WarningSink } from './drug-sync.shared';
import { NationalCatalogSyncService } from './national-catalog-sync.service';
import { ControlledChange, DrugRepository, PrescriptionChange } from './repositories/drug.repository';

/** Lô 500 thuốc / transaction, nghỉ 50 ms giữa lô để không chiếm DB. */
export const APPLY_BATCH_SIZE = 500;
const BATCH_PAUSE_MS = 50;
const APPLY_TX_TIMEOUT_MS = 60_000;
const FINAL_TX_TIMEOUT_MS = 180_000;

/** Một lần đồng bộ chuyển INACTIVE quá tỉ lệ này của thuốc đang ACTIVE thì coi là nghi nguồn lỗi, phải `force`. */
export const MAX_DEACTIVATE_RATIO = 0.1;

const SYNC_AUDIT_LABEL = 'Đồng bộ CSDL Dược';

/**
 * 12 cột chịu quy tắc conflict. Cột thứ 13 `code` là khoá đồng bộ: luôn ghi theo nguồn, không bao giờ conflict.
 */
const FIELDS = [
  'name',
  'registrationNumber',
  'registeredAt',
  'registrationExpiresAt',
  'strength',
  'ingredients',
  'isPrescription',
  'specialControlType',
  'drugGroup',
  'manufacturerName',
  'countryOfOrigin',
  'route',
] as const;
type Field = (typeof FIELDS)[number];
type Cols = Pick<MappedDrugColumns, Field>;
type Plain = string | number | boolean | null;

/** Độ dài tối đa của cột `varchar` trong `drugs` (cột `text` như `strength` không giới hạn, không cắt). */
const MAX_LEN: Partial<Record<Field | 'code' | 'oldRegistrationNumber', number>> = {
  code: 50,
  name: 250,
  registrationNumber: 50,
  oldRegistrationNumber: 50,
  drugGroup: 100,
  countryOfOrigin: 100,
  route: 100,
};

const LOCAL_SELECT = {
  id: true,
  code: true,
  sourceHash: true,
  sourceSnapshot: true,
  name: true,
  registrationNumber: true,
  registeredAt: true,
  registrationExpiresAt: true,
  strength: true,
  ingredients: true,
  isPrescription: true,
  specialControlType: true,
  drugGroup: true,
  manufacturerName: true,
  countryOfOrigin: true,
  route: true,
} satisfies Prisma.DrugSelect;
type LocalDrug = Prisma.DrugGetPayload<{ select: typeof LOCAL_SELECT }>;

/** So sánh giá trị: chuẩn hoá về chuỗi (boolean `true`/`false`, ngày `YYYY-MM-DD`), null / chuỗi rỗng = rỗng. */
function norm(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const text = String(value as string | number);
  return text === '' ? null : text;
}

/** Giá trị cột `drugs` ở dạng của bản map (ngày → `YYYY-MM-DD`). */
function plain(value: unknown): Plain {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value === undefined ? null : (value as Plain);
}

const toDay = (day: string | null): Date | null => (day ? new Date(`${day}T00:00:00.000Z`) : null);

interface PreparedDrug {
  hash: string;
  cols: MappedDrugColumns;
  oldRegistrationNumber: string | null;
  packagings: StagedDrug['packagings'];
}

interface Decision {
  /** Giá trị cuối cùng của 12 cột sau khi áp quy tắc. */
  final: Cols;
  /** Cột giữ giá trị nhập tay khác nguồn → tạo/cập nhật conflict. */
  conflicts: { field: Field; local: string | null; source: string | null }[];
  /** Giá trị nguồn lần này (đã chuẩn hoá) theo cột — để chuyển conflict cũ sang SUPERSEDED. */
  source: Record<Field, string | null>;
  /** Cột nguồn đổi so với lần trước (S ≠ P), hiển thị ở danh sách thuốc của đợt. */
  changed: Field[];
}

/** Quy tắc conflict cho một thuốc: `L` hiện tại, `P` nguồn lần trước (null = chưa có), `S` nguồn lần này. */
export function decide(
  local: LocalDrug,
  previous: Record<string, unknown> | null,
  source: MappedDrugColumns,
): Decision {
  const final = {} as Record<Field, Plain>;
  const sourceNorm = {} as Record<Field, string | null>;
  const conflicts: Decision['conflicts'] = [];
  const changed: Field[] = [];
  for (const field of FIELDS) {
    const l = norm(local[field]);
    const p = norm(previous?.[field]);
    const s = norm(source[field]);
    sourceNorm[field] = s;
    final[field] = plain(local[field]);
    if (s === p) continue;
    changed.push(field);
    if (l === p || l === null || l === s) final[field] = source[field];
    else if (s !== null) conflicts.push({ field, local: l, source: s });
  }
  return { final: final as unknown as Cols, conflicts, source: sourceNorm, changed };
}

/**
 * Một cột đổi: `from` = giá trị trong máy trước khi áp, `to` = giá trị NGUỒN lần này (chuỗi đầy đủ, không cắt).
 * `conflict: true` = máy giữ giá trị nhập tay khác nguồn nên `to` chưa được áp (xem màn xung đột).
 */
export type ChangeEntry = { from: string | null; to: string | null; conflict?: true };

export function buildChanges(local: LocalDrug, decision: Decision): Record<string, ChangeEntry> {
  const conflictFields = new Set<string>(decision.conflicts.map((c) => c.field));
  const changes: Record<string, ChangeEntry> = {};
  for (const field of decision.changed) {
    const from = norm(local[field]);
    const to = decision.source[field];
    if (from === to) continue;
    changes[field] = conflictFields.has(field) ? { from, to, conflict: true } : { from, to };
  }
  return changes;
}

export interface BatchStats {
  inserted: number;
  updated: number;
  unchanged: number;
  promoted: number;
  conflicts: number;
  /** Dòng chi tiết của lô, ghi cùng transaction với lô. */
  items: Prisma.DrugSyncRunItemCreateManyInput[];
  /** Cảnh báo của lô: người gọi ghi trong CÙNG transaction (`WarningSink.writeInTx`) rồi `commit` sau khi transaction xong. */
  warnings: string[];
  /** Mã đơn vị quốc gia chưa có mà lô này đã cảnh báo: chỉ nhập vào tập chung sau khi lô commit. */
  unknownUnits: string[];
}

/** Sau khi transaction của lô/trang đã commit: nhập cảnh báo vào bộ gom và mã đơn vị đã cảnh báo vào tập chung. */
export function settleBatch(
  ctx: ApplyContext,
  unknownUnits: Set<string>,
  ...parts: { warnings: string[]; unknownUnits: string[] }[]
): void {
  for (const part of parts) {
    ctx.warnings.commit(part.warnings);
    for (const code of part.unknownUnits) unknownUnits.add(code);
  }
}

export interface ApplyContext {
  run: DrugSyncRun;
  /** Mốc `syncedAt` của run (= `startedAt`), ổn định khi resume. */
  stamp: Date;
  actor: AuditActor;
  actorId: string;
  warnings: WarningSink;
}

export function auditActorOfRun(createdBy: string | null): AuditActor {
  if (!createdBy) return jobActor();
  return { userId: createdBy, type: 'USER', roleCode: null, branchId: null, ip: null, requestId: null };
}

export const actorIdOfRun = (createdBy: string | null): string => createdBy ?? SYSTEM_ACTOR_ID;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Giai đoạn APPLYING: áp thuốc đã tải (bảng tạm) vào `drugs` theo lô, rồi INACTIVE + cờ hàng hoá + ghi nhật ký. */
@Injectable()
export class DrugSyncApplyService {
  private readonly logger = new Logger(DrugSyncApplyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly drugs: DrugRepository,
    private readonly national: NationalCatalogSyncService,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * Rào 10% sớm ngay khi tải trang 1 (FULL không limit/force): nếu tổng thuốc nguồn báo thấp hơn quá 10% số thuốc DQG
   * đang ACTIVE hiện có thì huỷ trước khi ghi bất kỳ lô nào. Rào chính xác theo `syncedAt` ở `finalize` vẫn giữ.
   */
  async assertSourceTotalNotSuspicious(run: DrugSyncRun, sourceTotal: number): Promise<void> {
    if (run.kind !== 'FULL' || run.limit || run.force) return;
    const active = await this.prisma.drug.count({ where: { source: 'DQG', status: 'ACTIVE', isDeleted: false } });
    if (active > 0 && active - sourceTotal > active * MAX_DEACTIVATE_RATIO) {
      throw new ErrorException({
        code: ErrorCode.DRUG_SYNC_SUSPICIOUS,
        message: `Nguồn chỉ trả ${sourceTotal}/${active} thuốc đang hoạt động (thiếu quá ${MAX_DEACTIVATE_RATIO * 100}%), nghi nguồn lỗi. Kiểm tra nguồn rồi chạy lại với force`,
      });
    }
  }

  /**
   * Áp một nhóm thuốc đã map ngay trong transaction hiện có (dùng khi đồng bộ cuốn chiếu từng trang).
   * `recordItems = false` dùng cho bản trùng id thắng bản trang trước: cập nhật lại `drugs` nhưng không ghi trùng item.
   */
  async applyStagedRows(
    tx: Prisma.TransactionClient,
    ctx: ApplyContext,
    batch: { code: string; payload: Prisma.JsonValue; hash: string }[],
    unitCodes: ReadonlySet<string>,
    unknownUnits: Set<string>,
    options?: { recordItems?: boolean },
  ): Promise<BatchStats> {
    if (!batch.length) {
      return {
        inserted: 0,
        updated: 0,
        unchanged: 0,
        promoted: 0,
        conflicts: 0,
        items: [],
        warnings: [],
        unknownUnits: [],
      };
    }
    const stats = await this.applyBatch(tx, ctx, batch, unitCodes, unknownUnits);
    if (options?.recordItems !== false && stats.items.length) {
      await tx.drugSyncRunItem.createMany({ data: stats.items });
    }
    return stats;
  }

  /**
   * Áp nốt các dòng trong bảng tạm chưa ghi sang `drug_sync_run_items` (tương thích run từng tạm dừng ở phiên bản cũ;
   * run cuốn chiếu mới sẽ trả rỗng ngay ở truy vấn đầu tiên).
   */
  async applyUnrecorded(ctx: ApplyContext, unitCodes: ReadonlySet<string>, unknownUnits: Set<string>): Promise<void> {
    const { run } = ctx;
    let last = run.applyCursor ?? '';
    for (;;) {
      const batch = await this.prisma.$queryRaw<{ code: string; payload: Prisma.JsonValue; hash: string }[]>`
        SELECT i."code", i."payload", i."hash" FROM "drug_sync_items" i
        WHERE i."runId" = ${run.id}::uuid AND i."code" > ${last}
          AND NOT EXISTS (
            SELECT 1 FROM "drug_sync_run_items" r WHERE r."runId" = ${run.id}::uuid AND r."code" = i."code")
        ORDER BY i."code" ASC LIMIT ${APPLY_BATCH_SIZE}`;
      if (!batch.length) break;
      last = batch[batch.length - 1].code;

      let stats!: BatchStats;
      await this.prisma.$transaction(
        async (tx) => {
          stats = await this.applyStagedRows(tx, ctx, batch, unitCodes, unknownUnits);
          await ctx.warnings.writeInTx(tx, run.id, stats.warnings);
          const { count } = await tx.drugSyncRun.updateMany({
            where: { id: run.id, status: { in: ['FETCHING', 'APPLYING'] } },
            data: {
              inserted: { increment: stats.inserted },
              updated: { increment: stats.updated },
              unchanged: { increment: stats.unchanged },
              promoted: { increment: stats.promoted },
              conflicts: { increment: stats.conflicts },
              applyCursor: last,
              heartbeatAt: new Date(),
            },
          });
          if (!count) throw new RunInterruptedError();
        },
        { timeout: APPLY_TX_TIMEOUT_MS },
      );
      settleBatch(ctx, unknownUnits, stats);
      await sleep(BATCH_PAUSE_MS);
    }
  }

  /** Áp toàn bộ staging của run. Ném `RunInterruptedError` nếu run bị huỷ, lỗi khác → worker đánh FAILED. */
  async apply(ctx: ApplyContext): Promise<void> {
    const { run } = ctx;
    // Resume giữa chừng: KHÔNG đặt lại bộ đếm, cộng dồn tiếp từ giá trị run hiện có (thuốc đã áp rơi vào `unchanged`).
    await this.assertNotSuspicious(ctx);
    const unitCodes = (await this.national.loadLookups()).unitCodes;
    const unknownUnits = new Set<string>();

    // Tiếp tục sau tạm dừng / treo: bắt đầu sau mã đã ghi xong cuối cùng, không ghi lại lô cũ.
    let last = run.applyCursor ?? '';
    for (;;) {
      const batch = await this.prisma.drugSyncItem.findMany({
        where: { runId: run.id, code: { gt: last } },
        orderBy: { code: 'asc' },
        take: APPLY_BATCH_SIZE,
      });
      if (!batch.length) break;
      last = batch[batch.length - 1].code;

      let stats!: BatchStats;
      await this.prisma.$transaction(
        async (tx) => {
          stats = await this.applyBatch(tx, ctx, batch, unitCodes, unknownUnits);
          await ctx.warnings.writeInTx(tx, run.id, stats.warnings);
          if (stats.items.length) await tx.drugSyncRunItem.createMany({ data: stats.items });
          // Ghi số liệu + con trỏ + heartbeat cùng transaction; run không còn APPLYING (huỷ/tạm dừng) thì rollback cả lô.
          const { count } = await tx.drugSyncRun.updateMany({
            where: { id: run.id, status: 'APPLYING' },
            data: {
              inserted: { increment: stats.inserted },
              updated: { increment: stats.updated },
              unchanged: { increment: stats.unchanged },
              promoted: { increment: stats.promoted },
              conflicts: { increment: stats.conflicts },
              applyCursor: last,
              heartbeatAt: new Date(),
            },
          });
          if (!count) throw new RunInterruptedError();
        },
        { timeout: APPLY_TX_TIMEOUT_MS },
      );
      settleBatch(ctx, unknownUnits, stats);
      await sleep(BATCH_PAUSE_MS);
    }
  }

  /**
   * Rào 10% TRƯỚC khi ghi lô nào (FULL không limit): đếm thuốc DQG ACTIVE chưa xoá sẽ bị INACTIVE vì vắng trong staging.
   * Vượt ngưỡng mà không `force` → ném `DRUG_SYNC_SUSPICIOUS`. Rào cuối ở `finalize` vẫn giữ.
   */
  private async assertNotSuspicious(ctx: ApplyContext): Promise<void> {
    const { run } = ctx;
    if (run.kind !== 'FULL' || run.limit || run.force) return;
    const [active, missing] = await Promise.all([
      this.prisma.drug.count({ where: { source: 'DQG', status: 'ACTIVE', isDeleted: false } }),
      this.prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS "n" FROM "drugs" d
        WHERE d."source" = 'DQG' AND d."status" = 'ACTIVE' AND d."isDeleted" = false
          AND NOT EXISTS (
            SELECT 1 FROM "drug_sync_items" i WHERE i."runId" = ${run.id}::uuid AND i."code" = d."code")`,
    ]);
    const stale = Number(missing[0]?.n ?? 0);
    if (stale > active * MAX_DEACTIVATE_RATIO) {
      throw new ErrorException({
        code: ErrorCode.DRUG_SYNC_SUSPICIOUS,
        message: `Đồng bộ sẽ chuyển ${stale}/${active} thuốc sang INACTIVE (vượt ${MAX_DEACTIVATE_RATIO * 100}%), nghi nguồn lỗi. Kiểm tra nguồn rồi chạy lại với force`,
      });
    }
  }

  private async applyBatch(
    tx: Prisma.TransactionClient,
    ctx: ApplyContext,
    batch: { code: string; payload: Prisma.JsonValue; hash: string }[],
    unitCodes: ReadonlySet<string>,
    unknownUnits: Set<string>,
  ): Promise<BatchStats> {
    const { stamp, actorId } = ctx;
    const warnings: string[] = [];
    const newUnknown = new Set<string>();
    const stats: BatchStats = {
      inserted: 0,
      updated: 0,
      unchanged: 0,
      promoted: 0,
      conflicts: 0,
      items: [],
      warnings,
      unknownUnits: [],
    };
    const items = batch.map((row) => this.prepare(row, warnings));

    // 1) Xác định thuốc liên quan (chưa đọc giá trị L): theo code → MANUAL theo số ĐK (cả số cũ) → thêm mới.
    const codeRows = await tx.drug.findMany({
      where: { code: { in: items.map((i) => i.cols.code) } },
      select: { id: true, code: true },
    });
    const idByCode = new Map(codeRows.map((d) => [d.code, d.id]));

    const unmatched = items.filter((i) => !idByCode.has(i.cols.code));
    const manualByReg = await this.findManualByRegistration(tx, unmatched);
    const manualIdByCode = new Map<string, string>();
    const usedManual = new Set<string>();
    const insertItems: PreparedDrug[] = [];
    for (const item of unmatched) {
      const candidates = new Set<string>();
      for (const reg of [item.cols.registrationNumber, item.oldRegistrationNumber]) {
        if (!reg) continue;
        for (const id of manualByReg.get(normalizeRegistration(reg)) ?? []) candidates.add(id);
      }
      if (candidates.size > 1) {
        warnings.push(
          `Thuốc nguồn ${item.cols.code} (${item.cols.registrationNumber ?? '-'}) trùng ${candidates.size} thuốc MANUAL, không nâng cấp, thêm mới`,
        );
        insertItems.push(item);
      } else if (candidates.size === 1) {
        const [manualId] = [...candidates];
        if (usedManual.has(manualId)) {
          warnings.push(
            `Thuốc MANUAL ${manualId} khớp nhiều thuốc nguồn, chỉ nâng cấp cho thuốc đầu tiên; ${item.cols.code} thêm mới`,
          );
          insertItems.push(item);
        } else {
          usedManual.add(manualId);
          manualIdByCode.set(item.cols.code, manualId);
        }
      } else {
        insertItems.push(item);
      }
    }

    // 2) Khoá TRƯỚC khi đọc L và trước mọi UPDATE: cùng khoá với resolve của DrugConflictService
    // (+ số đăng ký chuẩn hoá cho thuốc thêm mới / nâng cấp, như RegistrationDuplicateChecker.lock).
    const involvedIds = [...new Set([...idByCode.values(), ...manualIdByCode.values()])];
    const registrationKeys: string[] = [];
    for (const item of [...insertItems, ...unmatched.filter((i) => manualIdByCode.has(i.cols.code))]) {
      if (item.cols.registrationNumber)
        registrationKeys.push(`drug-registration:${normalizeRegistration(item.cols.registrationNumber)}`);
    }
    await lockAdvisoryKeys(tx, [
      ...involvedIds.map((id) => `drug-conflict:${id}`),
      ...involvedIds.map((id) => `drug:${id}`),
      ...registrationKeys,
    ]);

    // 3) Đã có khoá: đọc lại dòng (L) rồi mới quyết định. Dòng `isDeleted = true` khớp theo code vẫn được cập nhật
    // dữ liệu nguồn nhưng KHÔNG bật lại `isDeleted` (bulkUpdate không đụng cột này).
    const localRows = involvedIds.length
      ? await tx.drug.findMany({
          where: { id: { in: involvedIds } },
          select: { ...LOCAL_SELECT, source: true, isDeleted: true },
        })
      : [];
    const locals = new Map(localRows.map((d) => [d.id, d]));

    const unchangedIds: string[] = [];
    const toUpdate: {
      item: PreparedDrug;
      local: LocalDrug;
      previous: Record<string, unknown> | null;
      promoted: boolean;
    }[] = [];
    const toInsert: PreparedDrug[] = [...insertItems];

    for (const item of items) {
      const codeId = idByCode.get(item.cols.code);
      if (codeId) {
        const local = locals.get(codeId);
        if (!local) toInsert.push(item);
        else if (local.sourceHash === item.hash) unchangedIds.push(local.id);
        else toUpdate.push({ item, local, previous: asRecord(local.sourceSnapshot), promoted: false });
        continue;
      }
      const manualId = manualIdByCode.get(item.cols.code);
      if (manualId) {
        const local = locals.get(manualId);
        // P rỗng khi nâng cấp: L rỗng hoặc = S thì ghi, khác thì conflict.
        if (local && local.source === 'MANUAL' && !local.isDeleted) {
          toUpdate.push({ item, local, previous: null, promoted: true });
        } else {
          toInsert.push(item);
        }
      }
    }

    // Không đổi: chỉ làm mới dấu thời gian đồng bộ + ACTIVE, và đóng PENDING mà L đã bằng giá trị nguồn.
    if (unchangedIds.length) {
      await tx.drug.updateMany({ where: { id: { in: unchangedIds } }, data: { syncedAt: stamp, status: 'ACTIVE' } });
      await this.supersedeUnchanged(tx, unchangedIds);
      stats.unchanged = unchangedIds.length;
      for (const id of unchangedIds) {
        stats.items.push({
          runId: ctx.run.id,
          entity: 'DRUG',
          action: 'UNCHANGED',
          code: locals.get(id)?.code ?? '',
          drugId: id,
        });
      }
    }

    const packagingOwners: { drugId: string; item: PreparedDrug }[] = [];

    if (toInsert.length) {
      const rows = toInsert.map((item): Prisma.DrugCreateManyInput => {
        const id = randomUUID();
        packagingOwners.push({ drugId: id, item });
        const c = item.cols;
        return {
          id,
          code: c.code,
          source: 'DQG',
          status: 'ACTIVE',
          name: c.name,
          registrationNumber: c.registrationNumber,
          registeredAt: toDay(c.registeredAt),
          registrationExpiresAt: toDay(c.registrationExpiresAt),
          strength: c.strength,
          ingredients: c.ingredients,
          isPrescription: c.isPrescription,
          specialControlType: c.specialControlType,
          drugGroup: c.drugGroup,
          manufacturerName: c.manufacturerName,
          countryOfOrigin: c.countryOfOrigin,
          route: c.route,
          oldRegistrationNumber: item.oldRegistrationNumber,
          sourceSnapshot: c as unknown as Prisma.InputJsonValue,
          sourceHash: item.hash,
          syncedAt: stamp,
          createdBy: actorId,
        };
      });
      await tx.drug.createMany({ data: rows });
      stats.inserted = rows.length;
      for (const row of rows) {
        stats.items.push({ runId: ctx.run.id, entity: 'DRUG', action: 'INSERTED', code: row.code, drugId: row.id });
      }
    }

    if (toUpdate.length) {
      const decisions = toUpdate.map((u) => decide(u.local, u.previous, u.item.cols));
      await this.bulkUpdate(tx, toUpdate, decisions, ctx);
      const changedIds = toUpdate.map((u) => u.local.id);
      stats.conflicts = await this.saveConflicts(tx, ctx, toUpdate, decisions);
      for (const [i, u] of toUpdate.entries()) {
        packagingOwners.push({ drugId: u.local.id, item: u.item });
        if (u.promoted) stats.promoted++;
        else stats.updated++;
        stats.items.push({
          runId: ctx.run.id,
          entity: 'DRUG',
          action: u.promoted ? 'PROMOTED' : 'UPDATED',
          code: u.item.cols.code,
          drugId: u.local.id,
          changedFields: decisions[i].changed,
          changes: buildChanges(u.local, decisions[i]) as Prisma.InputJsonValue,
          conflictCount: decisions[i].conflicts.length,
        });
      }
      await tx.drugPackaging.deleteMany({ where: { drugId: { in: changedIds } } });

      const promoted = toUpdate.filter((u) => u.promoted);
      if (promoted.length) {
        await this.audit.record(
          tx,
          ctx.actor,
          promoted.map((u): AuditEntry => ({
            event: 'DRUG.PROMOTED_FROM_MANUAL',
            entityType: 'drugs',
            entityId: u.local.id,
            entityLabel: u.item.cols.code,
            branchIds: [],
            before: { source: 'MANUAL', code: u.local.code, registrationNumber: u.local.registrationNumber },
            after: { source: 'DQG', code: u.item.cols.code },
            metadata: { syncId: ctx.run.id },
          })),
        );
      }
    }

    // Packagings: bỏ dòng có unit_id chưa có trong `national_units` (cảnh báo mỗi mã một lần).
    const packagings: Prisma.DrugPackagingCreateManyInput[] = [];
    for (const { drugId, item } of packagingOwners) {
      let position = 0;
      for (const p of item.packagings) {
        if (!unitCodes.has(p.nationalUnitCode)) {
          if (!unknownUnits.has(p.nationalUnitCode) && !newUnknown.has(p.nationalUnitCode)) {
            newUnknown.add(p.nationalUnitCode);
            warnings.push(
              `Bỏ quy cách đóng gói có unit_id ${p.nationalUnitCode} chưa có trong danh mục đơn vị quốc gia`,
            );
          }
          continue;
        }
        packagings.push({
          drugId,
          position: position++,
          nationalUnitCode: p.nationalUnitCode,
          gtin: p.gtin?.slice(0, 50) ?? null,
        });
      }
    }
    if (packagings.length) await tx.drugPackaging.createMany({ data: packagings });

    stats.unknownUnits = [...newUnknown];
    return stats;
  }

  /** Đọc bản đã map từ staging, cắt chuỗi vượt độ dài cột (kèm cảnh báo). */
  private prepare(row: { code: string; payload: Prisma.JsonValue; hash: string }, warnings: string[]): PreparedDrug {
    const staged = row.payload as unknown as StagedDrug;
    const cols = { ...staged.columns } as MappedDrugColumns;
    const clip = <K extends keyof typeof MAX_LEN>(key: K, value: string | null): string | null => {
      const max = MAX_LEN[key];
      if (value === null || max === undefined || value.length <= max) return value;
      warnings.push(`Cắt ${key} của thuốc ${staged.columns.code} từ ${value.length} xuống ${max} ký tự`);
      return value.slice(0, max);
    };
    cols.name = clip('name', cols.name) as string;
    cols.registrationNumber = clip('registrationNumber', cols.registrationNumber);
    cols.drugGroup = clip('drugGroup', cols.drugGroup);
    cols.countryOfOrigin = clip('countryOfOrigin', cols.countryOfOrigin);
    cols.route = clip('route', cols.route);
    return {
      hash: row.hash,
      cols,
      oldRegistrationNumber: clip('oldRegistrationNumber', staged.oldRegistrationNumber),
      packagings: staged.packagings ?? [],
    };
  }

  /** Một câu truy vấn cho cả lô: id thuốc MANUAL chưa xoá có số đăng ký chuẩn hoá khớp số đăng ký (hiện/cũ) của thuốc nguồn. */
  private async findManualByRegistration(
    tx: Prisma.TransactionClient,
    items: readonly PreparedDrug[],
  ): Promise<Map<string, string[]>> {
    const norms = new Set<string>();
    for (const item of items) {
      for (const reg of [item.cols.registrationNumber, item.oldRegistrationNumber]) {
        if (reg) norms.add(normalizeRegistration(reg));
      }
    }
    const result = new Map<string, string[]>();
    if (!norms.size) return result;
    // `\\s` trong template JS thành `\s` trong SQL (regex khoảng trắng của Postgres), giống RegistrationDuplicateChecker.
    const matches = await tx.$queryRaw<{ id: string; reg: string }[]>`
      SELECT d."id", upper(regexp_replace(d."registrationNumber", '\\s', '', 'g')) AS "reg"
      FROM "drugs" d
      WHERE d."source" = 'MANUAL' AND d."isDeleted" = false
        AND upper(regexp_replace(d."registrationNumber", '\\s', '', 'g')) = ANY(${[...norms]}::text[])`;
    for (const m of matches) result.set(m.reg, [...(result.get(m.reg) ?? []), m.id]);
    return result;
  }

  /**
   * Thuốc không đổi so với nguồn: đóng (SUPERSEDED) mọi PENDING mà giá trị cục bộ hiện tại đã bằng giá trị nguồn của
   * conflict. Một câu UPDATE, so cột theo `field` bằng CASE.
   */
  private async supersedeUnchanged(tx: Prisma.TransactionClient, drugIds: readonly string[]): Promise<void> {
    await this.closeResolvedConflicts(tx, Prisma.sql`AND d."id" = ANY(${[...drugIds]}::uuid[])`);
  }

  /** Đóng PENDING mà giá trị hiện tại của thuốc đã bằng `sourceValue`; `scope` thu hẹp phạm vi (rỗng = mọi thuốc). */
  private async closeResolvedConflicts(tx: Prisma.TransactionClient, scope: Prisma.Sql): Promise<void> {
    await tx.$executeRaw`
      UPDATE "drug_field_conflicts" c SET "status" = 'SUPERSEDED', "resolvedAt" = now()
      FROM "drugs" d
      WHERE c."drugId" = d."id" AND c."status" = 'PENDING' ${scope}
        AND c."sourceValue" = (CASE c."field"
          WHEN 'name' THEN d."name"
          WHEN 'registrationNumber' THEN d."registrationNumber"
          WHEN 'registeredAt' THEN to_char(d."registeredAt", 'YYYY-MM-DD')
          WHEN 'registrationExpiresAt' THEN to_char(d."registrationExpiresAt", 'YYYY-MM-DD')
          WHEN 'strength' THEN d."strength"
          WHEN 'ingredients' THEN d."ingredients"
          WHEN 'isPrescription' THEN d."isPrescription"::text
          WHEN 'specialControlType' THEN d."specialControlType"::text
          WHEN 'drugGroup' THEN d."drugGroup"
          WHEN 'manufacturerName' THEN d."manufacturerName"
          WHEN 'countryOfOrigin' THEN d."countryOfOrigin"
          WHEN 'route' THEN d."route"
        END)`;
  }

  /**
   * Chốt danh sách xung đột của đợt (idempotent): tự đóng xung đột đã hết, chụp mọi xung đột còn chờ duyệt (và vừa tự
   * hết trong đợt) vào `drug_sync_run_conflicts`, đếm lại 3 số liệu ghi vào run. Chạy lại không sinh trùng.
   */
  async snapshotConflicts(
    tx: Prisma.TransactionClient,
    run: Pick<DrugSyncRun, 'id' | 'startedAt' | 'createdAt'>,
  ): Promise<void> {
    const since = run.startedAt ?? run.createdAt;
    await this.closeResolvedConflicts(tx, Prisma.empty);
    await tx.$executeRaw`
      INSERT INTO "drug_sync_run_conflicts" ("runId", "conflictId", "isNew")
      SELECT ${run.id}::uuid, c."id", false FROM "drug_field_conflicts" c
      WHERE c."status" = 'PENDING' OR (c."status" = 'SUPERSEDED' AND c."resolvedAt" >= ${since})
      ON CONFLICT DO NOTHING`;
    const rows = await tx.$queryRaw<{ fresh: bigint; carried: bigint; auto: bigint }[]>`
      SELECT
        count(*) FILTER (WHERE s."isNew" AND NOT (c."status" = 'SUPERSEDED' AND c."resolvedAt" >= ${since})) AS "fresh",
        count(*) FILTER (WHERE NOT s."isNew" AND NOT (c."status" = 'SUPERSEDED' AND c."resolvedAt" >= ${since})) AS "carried",
        count(*) FILTER (WHERE c."status" = 'SUPERSEDED' AND c."resolvedAt" >= ${since}) AS "auto"
      FROM "drug_sync_run_conflicts" s JOIN "drug_field_conflicts" c ON c."id" = s."conflictId"
      WHERE s."runId" = ${run.id}::uuid`;
    const row = rows[0];
    await tx.drugSyncRun.update({
      where: { id: run.id },
      data: {
        conflictsNew: Number(row?.fresh ?? 0),
        conflictsCarried: Number(row?.carried ?? 0),
        conflictsAutoClosed: Number(row?.auto ?? 0),
      },
    });
  }

  /** Chốt xung đột ngoài luồng chính (tạm dừng / huỷ / lỗi): lỗi chỉ ghi log, không làm hỏng việc đang xử lý. */
  async snapshotQuietly(runId: string): Promise<void> {
    try {
      const run = await this.prisma.drugSyncRun.findUnique({ where: { id: runId } });
      if (!run || run.kind === 'UNITS') return;
      await this.prisma.$transaction((tx) => this.snapshotConflicts(tx, run), { timeout: FINAL_TX_TIMEOUT_MS });
    } catch (error) {
      this.logger.warn(`Không chốt được danh sách xung đột của run ${runId}: ${(error as Error).message}`);
    }
  }

  /**
   * Ghi 12 cột (giá trị cuối sau quy tắc) + cột đồng bộ của mọi thuốc cần cập nhật bằng một câu `UPDATE … FROM
   * jsonb_to_recordset` (một tham số JSON, null và kiểu ngày/giờ/jsonb được Postgres tự ép theo khai báo cột).
   */
  private async bulkUpdate(
    tx: Prisma.TransactionClient,
    rows: { item: PreparedDrug; local: LocalDrug }[],
    decisions: Decision[],
    ctx: ApplyContext,
  ): Promise<void> {
    const payload = rows.map((row, i) => ({
      id: row.local.id,
      code: row.item.cols.code,
      ...decisions[i].final,
      oldRegistrationNumber: row.item.oldRegistrationNumber,
      sourceSnapshot: row.item.cols,
      sourceHash: row.item.hash,
    }));
    await tx.$executeRaw`
      UPDATE "drugs" d SET
        "code" = v."code", "source" = 'DQG', "status" = 'ACTIVE',
        "name" = v."name", "registrationNumber" = v."registrationNumber",
        "registeredAt" = v."registeredAt", "registrationExpiresAt" = v."registrationExpiresAt",
        "strength" = v."strength", "ingredients" = v."ingredients", "isPrescription" = v."isPrescription",
        "specialControlType" = v."specialControlType", "drugGroup" = v."drugGroup", "manufacturerName" = v."manufacturerName",
        "countryOfOrigin" = v."countryOfOrigin", "route" = v."route",
        "oldRegistrationNumber" = v."oldRegistrationNumber",
        "sourceSnapshot" = v."sourceSnapshot", "sourceHash" = v."sourceHash",
        "syncedAt" = ${ctx.stamp}, "updatedAt" = ${ctx.stamp}, "updatedBy" = ${ctx.actorId}::uuid
      FROM jsonb_to_recordset(${JSON.stringify(payload)}::jsonb) AS v(
        "id" uuid, "code" text, "name" text, "registrationNumber" text,
        "registeredAt" date, "registrationExpiresAt" date, "strength" text, "ingredients" text,
        "isPrescription" boolean, "specialControlType" smallint, "drugGroup" text, "manufacturerName" text,
        "countryOfOrigin" text, "route" text, "oldRegistrationNumber" text,
        "sourceSnapshot" jsonb, "sourceHash" text
      )
      WHERE d."id" = v."id"`;
  }

  /**
   * Tạo/cập nhật conflict PENDING (một dòng mỗi drugId+field, thuốc đã được khoá advisory đầu lô), chuyển PENDING cũ sang
   * SUPERSEDED khi giá trị cục bộ đã bằng nguồn hoặc nguồn đã về rỗng. Trả số dòng conflict tạo mới hoặc làm mới.
   */
  private async saveConflicts(
    tx: Prisma.TransactionClient,
    ctx: ApplyContext,
    rows: { local: LocalDrug }[],
    decisions: Decision[],
  ): Promise<number> {
    // Khoá `drug-conflict:<id>` đã lấy đầu lô (applyBatch).
    const ids = rows.map((r) => r.local.id);
    const pending = await tx.drugFieldConflict.findMany({
      where: { drugId: { in: ids }, status: 'PENDING' },
      select: { id: true, drugId: true, field: true },
    });
    const pendingBy = new Map(pending.map((p) => [`${p.drugId}:${p.field}`, p.id]));

    const create: Prisma.DrugFieldConflictCreateManyInput[] = [];
    const snapshots: Prisma.DrugSyncRunConflictCreateManyInput[] = [];
    const superseded: string[] = [];
    let touched = 0;
    for (const [i, row] of rows.entries()) {
      const decision = decisions[i];
      const drugId = row.local.id;
      const conflictFields = new Set<string>();
      for (const c of decision.conflicts) {
        conflictFields.add(c.field);
        const pendingId = pendingBy.get(`${drugId}:${c.field}`);
        touched++;
        if (pendingId) {
          await tx.drugFieldConflict.update({
            where: { id: pendingId },
            data: { localValue: c.local, sourceValue: c.source, syncRunId: ctx.run.id },
          });
          snapshots.push({ runId: ctx.run.id, conflictId: pendingId, isNew: false });
        } else {
          const id = randomUUID();
          create.push({
            id,
            drugId,
            field: c.field,
            localValue: c.local,
            sourceValue: c.source,
            syncRunId: ctx.run.id,
          });
          snapshots.push({ runId: ctx.run.id, conflictId: id, isNew: true });
        }
      }
      for (const field of FIELDS) {
        const pendingId = pendingBy.get(`${drugId}:${field}`);
        if (!pendingId || conflictFields.has(field)) continue;
        const s = decision.source[field];
        if (s === null || norm(decision.final[field]) === s) superseded.push(pendingId);
      }
    }
    if (create.length) await tx.drugFieldConflict.createMany({ data: create });
    if (snapshots.length) await tx.drugSyncRunConflict.createMany({ data: snapshots, skipDuplicates: true });
    if (superseded.length) {
      await tx.drugFieldConflict.updateMany({
        where: { id: { in: superseded }, status: 'PENDING' },
        data: { status: 'SUPERSEDED', resolvedAt: new Date() },
      });
    }
    return touched;
  }

  /**
   * Bước cuối sau khi áp xong mọi lô, trong MỘT transaction: (FULL không limit) rào 10% rồi INACTIVE thuốc vắng trong
   * nguồn, đồng bộ cờ kê đơn/kiểm soát của hàng hoá, nhật ký, đánh dấu run SUCCEEDED. Vượt rào mà không `force` thì ném
   * `DRUG_SYNC_SUSPICIOUS` (không ghi gì).
   */
  async finalize(ctx: ApplyContext): Promise<void> {
    const { run, stamp, actorId } = ctx;
    const fullScope = run.kind === 'FULL' && !run.limit;
    // Cảnh báo đã gom xong từ trước: ghi trước transaction để rollback (huỷ giữa chừng) không làm mất.
    await ctx.warnings.flush(this.prisma, run.id);
    await this.prisma.$transaction(
      async (tx) => {
        let deactivated = 0;
        const unitsOnly = run.kind === 'UNITS';
        if (fullScope) {
          const [active, stale] = await Promise.all([this.drugs.countActive(tx), this.drugs.countStale(tx, stamp)]);
          if (!run.force && stale > active * MAX_DEACTIVATE_RATIO) {
            throw new ErrorException({
              code: ErrorCode.DRUG_SYNC_SUSPICIOUS,
              message: `Đồng bộ sẽ chuyển ${stale}/${active} thuốc sang INACTIVE (vượt ${MAX_DEACTIVATE_RATIO * 100}%), nghi nguồn lỗi. Kiểm tra nguồn rồi chạy lại với force`,
            });
          }
          const gone = await this.drugs.deactivateStale(tx, stamp, actorId);
          deactivated = gone.length;
          for (let i = 0; i < gone.length; i += APPLY_BATCH_SIZE * 10) {
            await tx.drugSyncRunItem.createMany({
              data: gone.slice(i, i + APPLY_BATCH_SIZE * 10).map((d): Prisma.DrugSyncRunItemCreateManyInput => ({
                runId: run.id,
                entity: 'DRUG',
                action: 'DEACTIVATED',
                code: d.code,
                drugId: d.id,
              })),
            });
          }
        }
        const now = new Date();
        // Run UNITS không đụng thuốc nên không có gì để đồng bộ cờ.
        const prescription = unitsOnly ? [] : await this.drugs.syncProductPrescription(tx, now, actorId);
        const controlled = unitsOnly ? [] : await this.drugs.syncProductControlled(tx, now, actorId);

        // Chốt danh sách xung đột của đợt ngay trước khi đánh SUCCEEDED (cùng transaction).
        if (!unitsOnly) await this.snapshotConflicts(tx, run);

        const { count } = await tx.drugSyncRun.updateMany({
          where: { id: run.id, status: unitsOnly ? 'FETCHING' : 'APPLYING' },
          data: {
            status: 'SUCCEEDED',
            ...(unitsOnly ? {} : { deactivated }),
            finishedAt: now,
            heartbeatAt: now,
            warnings: ctx.warnings.toArray(),
          },
        });
        if (!count) throw new RunInterruptedError();
        const done = await tx.drugSyncRun.findUniqueOrThrow({ where: { id: run.id } });
        await this.audit.record(tx, ctx.actor, syncAuditEntries(done, prescription, controlled));
      },
      { timeout: FINAL_TX_TIMEOUT_MS },
    );
  }
}

function asRecord(value: Prisma.JsonValue | null): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Một dòng `DRUG.SYNCED` cho cả run + một dòng `PRODUCT.CONTROL_FLAGS_CHANGED` cho mỗi hàng bị đổi cờ. */
function syncAuditEntries(
  run: DrugSyncRun,
  changed: readonly PrescriptionChange[],
  controlled: readonly ControlledChange[],
): AuditEntry[] {
  const syncId = run.id;
  return [
    {
      event: 'DRUG.SYNCED',
      entityType: 'drugs',
      entityId: syncId,
      entityLabel: SYNC_AUDIT_LABEL,
      branchIds: [],
      metadata: {
        syncId,
        kind: run.kind,
        force: run.force,
        limit: run.limit,
        total: run.total,
        inserted: run.inserted,
        updated: run.updated,
        unchanged: run.unchanged,
        duplicates: run.duplicates,
        promoted: run.promoted,
        conflicts: run.conflicts,
        deactivated: run.deactivated,
        productsUpdated: changed.length,
      },
    },
    ...changed.map((product): AuditEntry => ({
      event: 'PRODUCT.CONTROL_FLAGS_CHANGED',
      entityType: 'products',
      entityId: product.id,
      entityLabel: product.code,
      branchIds: [],
      before: { requiresPrescription: product.before },
      after: { requiresPrescription: product.after },
      metadata: { syncId },
    })),
    // Thuốc vào danh mục kiểm soát đặc biệt → hàng hoá tự bật cờ kiểm soát.
    ...controlled.map((product): AuditEntry => ({
      event: 'PRODUCT.CONTROL_FLAGS_CHANGED',
      entityType: 'products',
      entityId: product.id,
      entityLabel: product.code,
      branchIds: [],
      before: { isControlled: false },
      after: { isControlled: true },
      metadata: { syncId },
    })),
  ];
}
