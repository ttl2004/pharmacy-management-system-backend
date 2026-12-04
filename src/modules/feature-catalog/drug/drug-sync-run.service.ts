import { Injectable } from '@nestjs/common';
import { DrugSyncItemAction, DrugSyncRun, DrugSyncStatus, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { DqgAccountService } from 'src/providers/csdl-duoc/dqg-account.service';
import { DqgRuntimeSettingsService } from 'src/providers/csdl-duoc/dqg-runtime-settings.service';
import { DRUG_FIELD_LABELS } from '../drug-conflict/drug-conflict.constants';
import { DrugSyncApplyService } from './drug-sync-apply.service';
import { STALE_HEARTBEAT_MINUTES } from './drug-sync.shared';
import {
  CreateDrugSyncRequest,
  DrugSyncRunItemsQuery,
  DrugSyncRunsQuery,
  DrugSyncRunWarningsQuery,
} from './dtos/drug-sync.request';

/** Run đang chạy: chặn duyệt xung đột. */
export const RUNNING_STATUSES: DrugSyncStatus[] = ['QUEUED', 'FETCHING', 'APPLYING'];

/** Run chưa kết thúc (kể cả tạm dừng): chặn tạo run mới (1608). */
export const OPEN_STATUSES: DrugSyncStatus[] = [...RUNNING_STATUSES, 'PAUSED'];

const FINISHED_STATUSES: DrugSyncStatus[] = ['SUCCEEDED', 'FAILED', 'CANCELLED'];

const ALL_ACTIONS: DrugSyncItemAction[] = ['INSERTED', 'UPDATED', 'PROMOTED', 'UNCHANGED', 'DEACTIVATED'];

const DAY_MS = 86_400_000;

type Client = Prisma.TransactionClient;

/** Đợt thuốc mới nhất (FULL/INCREMENTAL, không phải đợt con): nơi duy nhất còn được duyệt xung đột. */
export function findLatestDrugRun(client: Client): Promise<DrugSyncRun | null> {
  return client.drugSyncRun.findFirst({
    where: { kind: { in: ['FULL', 'INCREMENTAL'] }, parentRunId: null },
    orderBy: { createdAt: 'desc' },
  });
}

/** `DrugSyncRun` theo hợp đồng API: bỏ cột nội bộ, `warnings` là mảng chuỗi. */
export type DrugSyncRunView = Omit<DrugSyncRun, 'warnings' | 'heartbeatAt' | 'applyCursor' | 'donePages'> & {
  warnings: string[];
};

export function toRunView(run: DrugSyncRun): DrugSyncRunView {
  const view: Partial<DrugSyncRun> = { ...run };
  delete view.heartbeatAt;
  delete view.applyCursor;
  delete view.donePages;
  return {
    ...(view as Omit<DrugSyncRunView, 'warnings'>),
    warnings: Array.isArray(run.warnings) ? run.warnings.map(String) : [],
  };
}

function invalidState(message: string): ErrorException {
  return new ErrorException({ code: ErrorCode.DRUG_SYNC_RUN_STATE_INVALID, message });
}

/** Tạo / xem / tạm dừng / tiếp tục / huỷ run đồng bộ. Việc chạy do `DrugSyncWorker` nhặt run QUEUED. */
@Injectable()
export class DrugSyncRunService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly apply: DrugSyncApplyService,
    private readonly dqgSettings: DqgRuntimeSettingsService,
    private readonly accounts: DqgAccountService,
  ) {}

  /**
   * Tạo run QUEUED. Khoá advisory để hai request đồng thời không cùng tạo; đang có run chưa kết thúc → 1608.
   * Người bấm (`createdBy`) được kiểm tra kết nối + tài khoản CSDL Dược ngay lúc bấm, lỗi thì báo luôn thay vì để đợt
   * thất bại sau đó; run do lịch tự động (`createdBy` null) không kiểm tra, lỗi thì ghi vào lịch sử như thường.
   */
  async create(dto: CreateDrugSyncRequest, createdBy: string | null): Promise<{ runId: string }> {
    if (createdBy !== null) await this.accounts.assertChainReachable();
    const run = await this.prisma.$transaction(async (tx) => {
      await lockAdvisoryKeys(tx, ['drug-sync-run:create']);
      const open = await tx.drugSyncRun.count({ where: { status: { in: OPEN_STATUSES }, parentRunId: null } });
      if (open > 0) {
        throw new ErrorException({
          code: ErrorCode.DRUG_SYNC_IN_PROGRESS,
          message: 'Đang có một lần đồng bộ CSDL Dược chạy hoặc tạm dừng, đợi xong hoặc dừng trước khi tạo lần mới',
        });
      }
      // Dọn staging còn sót của mọi run đã kết thúc.
      await tx.drugSyncItem.deleteMany({ where: { run: { status: { in: FINISHED_STATUSES } } } });
      return tx.drugSyncRun.create({
        data: {
          kind: dto.kind,
          force: dto.force ?? false,
          limit: dto.kind === 'UNITS' ? null : (dto.limit ?? null),
          createdBy,
        },
        select: { id: true },
      });
    });
    return { runId: run.id };
  }

  async list(query: DrugSyncRunsQuery) {
    const where: Prisma.DrugSyncRunWhereInput = {};
    if (query.scope === 'DRUGS') where.kind = { in: ['FULL', 'INCREMENTAL'] };
    else if (query.scope === 'UNITS') where.kind = 'UNITS';
    if (query.bucket === 'OPEN') where.status = { in: OPEN_STATUSES };
    else if (query.bucket === 'FINISHED') where.status = { in: FINISHED_STATUSES };

    const [rows, total] = await Promise.all([
      this.prisma.drugSyncRun.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: query.limit,
        skip: (query.page - 1) * query.limit,
      }),
      this.prisma.drugSyncRun.count({ where }),
    ]);
    return {
      hits: rows.map(toRunView),
      total,
      page: query.page,
      totalPages: Math.ceil(total / query.limit),
      limit: query.limit,
    };
  }

  /** Run đang mở (chạy hoặc tạm dừng, mới nhất), không có thì null. */
  async current(): Promise<DrugSyncRunView | null> {
    const run = await this.prisma.drugSyncRun.findFirst({
      where: { status: { in: OPEN_STATUSES }, parentRunId: null },
      orderBy: { createdAt: 'desc' },
    });
    return run ? toRunView(run) : null;
  }

  private async findOrThrow(id: string): Promise<DrugSyncRun> {
    const run = await this.prisma.drugSyncRun.findUnique({ where: { id } });
    if (!run) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Lần đồng bộ không tồn tại' });
    return run;
  }

  /** Chi tiết run kèm trạng thái khoá xung đột, số chờ duyệt, run con, cờ đã dọn danh sách. */
  async get(id: string) {
    const run = await this.findOrThrow(id);
    const isDrugRun = run.kind !== 'UNITS';
    const finished = FINISHED_STATUSES.includes(run.status);
    const [latest, children, pendingConflicts, itemCount, snapshotCount, retention, unmappedUnits] = await Promise.all([
      (isDrugRun && !run.parentRunId) || run.parentRunId ? findLatestDrugRun(this.prisma) : Promise.resolve(null),
      this.prisma.drugSyncRun.findMany({
        where: { parentRunId: id },
        select: { id: true, status: true },
        orderBy: { createdAt: 'asc' },
      }),
      isDrugRun
        ? this.prisma.drugSyncRunConflict.count({ where: { runId: id, conflict: { status: 'PENDING' } } })
        : Promise.resolve(0),
      finished ? this.prisma.drugSyncRunItem.count({ where: { runId: id } }) : Promise.resolve(1),
      isDrugRun ? this.prisma.drugSyncRunConflict.count({ where: { runId: id } }) : Promise.resolve(1),
      this.dqgSettings.get(),
      run.kind === 'UNITS' ? this.countUnmappedUnits() : Promise.resolve(null),
    ]);

    const isLatestDrugRun = !run.parentRunId && latest?.id === id;
    // Đợt con (đơn vị tính) của đợt thuốc mới nhất: job dọn không đụng tới nên không coi là đã dọn.
    const childOfLatest = !!run.parentRunId && latest?.id === run.parentRunId;
    // Đợt từng có xung đột (số liệu chốt, null coi là 0) mới có chuyện "đã dọn" danh sách xung đột.
    const hadConflicts = (run.conflictsNew ?? 0) + (run.conflictsCarried ?? 0) + (run.conflictsAutoClosed ?? 0) > 0;
    let conflictLockReason: 'SYNC_RUNNING' | 'NOT_LATEST' | null = null;
    if (isDrugRun) {
      if (!isLatestDrugRun) conflictLockReason = 'NOT_LATEST';
      else if (RUNNING_STATUSES.includes(run.status)) conflictLockReason = 'SYNC_RUNNING';
    }
    const expired =
      !!run.finishedAt && Date.now() - run.finishedAt.getTime() > retention.syncHistoryRetentionDays * DAY_MS;

    return {
      ...toRunView(run),
      isLatestDrugRun,
      latestDrugRunId: run.parentRunId ? null : (latest?.id ?? null),
      conflictsEditable: isDrugRun && isLatestDrugRun && conflictLockReason === null,
      conflictLockReason,
      pendingConflicts,
      children,
      // Đợt thuốc mới nhất không bao giờ coi là đã dọn (còn duyệt xung đột, lỗi sớm cũng có thể 0 dòng).
      itemsPurged: !isLatestDrugRun && !childOfLatest && finished && itemCount === 0 && expired,
      conflictsPurged: isDrugRun && hadConflicts && !isLatestDrugRun && snapshotCount === 0 && expired,
      unmappedUnits,
    };
  }

  /** Đơn vị quốc gia đang hiệu lực mà chưa có đơn vị nội bộ nào ghép (đếm trực tiếp). */
  private async countUnmappedUnits(): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS "n" FROM "national_units" n
      WHERE n."isActive" AND NOT EXISTS (
        SELECT 1 FROM "units" u WHERE u."nationalUnitCode" = n."code" AND u."isDeleted" = false)`;
    return Number(rows[0]?.n ?? 0);
  }

  /** Mã đơn vị quốc gia của đợt mà hiện đang hiệu lực và chưa ghép nội bộ (cùng định nghĩa `countUnmappedUnits`). */
  private async unmappedCodesOfRun(runId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ code: string }[]>`
      SELECT i."code" FROM "drug_sync_run_items" i
      JOIN "national_units" n ON n."code" = i."code"
      WHERE i."runId" = ${runId}::uuid AND i."entity" = 'UNIT' AND n."isActive" AND NOT EXISTS (
        SELECT 1 FROM "units" u WHERE u."nationalUnitCode" = n."code" AND u."isDeleted" = false)`;
    return rows.map((r) => r.code);
  }

  /** Danh sách thuốc/đơn vị đã ghi của một đợt, mới ghi trước. Kèm số dòng theo từng kết quả cho tab lọc. */
  async items(id: string, query: DrugSyncRunItemsQuery) {
    const run = await this.findOrThrow(id);
    const isUnitsRun = run.kind === 'UNITS';
    const { page, limit } = query;
    const where: Prisma.DrugSyncRunItemWhereInput = { runId: id };
    if (query.action) where.action = query.action;
    // Nguồn ghép đơn vị chỉ có nghĩa với đợt đơn vị tính (đợt thuốc ~54k dòng, FE poll 3s: không tính).
    const unmappedCodes = isUnitsRun ? await this.unmappedCodesOfRun(id) : [];
    if (query.mapping === 'LINKED' || query.mapping === 'CREATED') {
      where.entity = 'UNIT';
      where.unitMapping = query.mapping;
    } else if (query.mapping === 'UNMAPPED') {
      where.entity = 'UNIT';
      where.code = { in: unmappedCodes };
    }
    const search = query.search?.trim();
    if (search) {
      const contains = { contains: search, mode: 'insensitive' as const };
      const matchedUnits = (
        await this.prisma.nationalUnit.findMany({ where: { name: contains }, select: { code: true }, take: 100 })
      ).map((u) => u.code);
      where.OR = [
        { code: contains },
        { drug: { OR: [{ name: contains }, { registrationNumber: contains }] } },
        ...(matchedUnits.length ? [{ entity: 'UNIT' as const, code: { in: matchedUnits } }] : []),
      ];
    }

    const [rows, total, grouped, mappingGroups] = await Promise.all([
      this.prisma.drugSyncRunItem.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { drug: { select: { id: true, name: true, registrationNumber: true, status: true } } },
      }),
      this.prisma.drugSyncRunItem.count({ where }),
      this.prisma.drugSyncRunItem.groupBy({ by: ['action'], where: { runId: id }, _count: { _all: true } }),
      isUnitsRun
        ? this.prisma.drugSyncRunItem.groupBy({
            by: ['unitMapping'],
            where: { runId: id, entity: 'UNIT', unitMapping: { not: null } },
            _count: { _all: true },
          })
        : Promise.resolve([] as { unitMapping: 'LINKED' | 'CREATED' | null; _count: { _all: number } }[]),
    ]);
    const mappingCount = (m: 'LINKED' | 'CREATED') => mappingGroups.find((g) => g.unitMapping === m)?._count._all ?? 0;
    const unitMappingCounts = isUnitsRun
      ? { LINKED: mappingCount('LINKED'), CREATED: mappingCount('CREATED'), UNMAPPED: unmappedCodes.length }
      : null;
    // Đợt cũ (trước khi lưu nguồn ghép) có ghép/tạo nhưng không item nào mang nguồn: danh sách lọc không có lịch sử.
    const unitMappingTracked =
      !unitMappingCounts ||
      unitMappingCounts.LINKED + unitMappingCounts.CREATED > 0 ||
      (run.unitsLinked ?? 0) + (run.unitsCreated ?? 0) === 0;

    const unitCodes = rows.filter((r) => r.entity === 'UNIT').map((r) => r.code);
    const [units, internal] = unitCodes.length
      ? await Promise.all([
          this.prisma.nationalUnit.findMany({ where: { code: { in: unitCodes } } }),
          this.prisma.unit.findMany({
            where: { nationalUnitCode: { in: unitCodes }, isDeleted: false },
            select: { id: true, code: true, name: true, nationalUnitCode: true },
          }),
        ])
      : [[], []];
    const unitByCode = new Map(units.map((u) => [u.code, u]));

    const counts = Object.fromEntries(ALL_ACTIONS.map((a) => [a, 0])) as Record<DrugSyncItemAction, number>;
    for (const g of grouped) counts[g.action] = g._count._all;

    return {
      hits: rows.map((row) => {
        const unit = unitByCode.get(row.code);
        return {
          id: row.id.toString(),
          entity: row.entity,
          action: row.action,
          code: row.code,
          changedFields: row.changedFields,
          changedFieldLabels: row.changedFields.map((f) => DRUG_FIELD_LABELS[f] ?? f),
          // `{ [field]: { from, to } }`; null với đợt cũ (trước khi lưu giá trị cũ -> mới) hoặc dòng không đổi.
          changes: row.changes,
          conflictCount: row.conflictCount,
          drug: row.entity === 'DRUG' ? row.drug : null,
          unit:
            row.entity === 'UNIT'
              ? {
                  code: row.code,
                  name: unit?.name ?? row.code,
                  isActive: unit?.isActive ?? false,
                  mappedUnits: internal
                    .filter((u) => u.nationalUnitCode === row.code)
                    .map((u) => ({ id: u.id, code: u.code, name: u.name })),
                }
              : null,
        };
      }),
      total,
      page,
      totalPages: Math.ceil(total / limit),
      limit,
      counts,
      unitMappingCounts,
      unitMappingTracked,
    };
  }

  /** Cảnh báo đầy đủ của một đợt (bảng `drug_sync_run_warnings`, đợt cũ đã backfill từ cột Json), theo thứ tự phát sinh. */
  async warnings(id: string, query: DrugSyncRunWarningsQuery) {
    await this.findOrThrow(id);
    const { page, limit } = query;
    const search = query.search?.trim();
    const where: Prisma.DrugSyncRunWarningWhereInput = { runId: id };
    if (search) where.message = { contains: search, mode: 'insensitive' };

    const [rows, total] = await Promise.all([
      this.prisma.drugSyncRunWarning.findMany({
        where,
        orderBy: { id: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.drugSyncRunWarning.count({ where }),
    ]);
    return {
      hits: rows.map((r) => ({ id: r.id.toString(), message: r.message, createdAt: r.createdAt })),
      total,
      page,
      totalPages: Math.ceil(total / limit),
      limit,
    };
  }

  /**
   * Tạm dừng run đang chạy (không áp cho UNITS và run con): đặt PAUSED + nhớ bước đang ở. Worker thấy ở lần kiểm kế
   * tiếp thì thoát êm, giữ bảng tạm.
   */
  async pause(id: string) {
    const run = await this.findOrThrow(id);
    const affected = await this.prisma.$executeRaw`
      UPDATE "drug_sync_runs" SET "resumeStatus" = "status", "status" = 'PAUSED', "pausedAt" = now()
      WHERE "id" = ${id}::uuid AND "status" IN ('QUEUED', 'FETCHING', 'APPLYING')
        AND "kind" <> 'UNITS' AND "parentRunId" IS NULL`;
    if (!affected) throw invalidState('Chỉ tạm dừng được đợt đồng bộ thuốc đang chạy');
    // Run chưa được worker nhặt thì không ai chốt xung đột, làm luôn tại đây.
    if (run.status === 'QUEUED') await this.apply.snapshotQuietly(id);
    return this.get(id);
  }

  /** Tiếp tục run PAUSED (kiểm tra tài khoản + kết nối trước): trả về bước đã dừng, worker nhặt lại trong ≤ 10 giây (heartbeat rỗng). */
  async resume(id: string) {
    // Chỉ đợt đang tạm dừng mới kiểm tra (đợt khác trả lỗi sai trạng thái như cũ); tài khoản/kết nối hỏng thì giữ nguyên tạm dừng.
    const run = await this.findOrThrow(id);
    if (run.status === 'PAUSED' && run.kind !== 'UNITS') await this.accounts.assertChainReachable();
    await this.prisma.$transaction(async (tx) => {
      await lockAdvisoryKeys(tx, ['drug-sync-run:create']);
      const affected = await tx.$executeRaw`
        UPDATE "drug_sync_runs"
        SET "status" = COALESCE("resumeStatus", 'QUEUED'::"DrugSyncStatus"), "resumeStatus" = NULL,
            "pausedAt" = NULL, "heartbeatAt" = NULL, "error" = NULL
        WHERE "id" = ${id}::uuid AND "status" = 'PAUSED'`;
      if (!affected) {
        await this.findOrThrow(id);
        throw invalidState('Chỉ tiếp tục được đợt đồng bộ đang tạm dừng');
      }
    });
    return this.get(id);
  }

  /**
   * Dừng hẳn run chưa kết thúc (kể cả tạm dừng): đặt CANCELLED. Run đang chạy thì worker thấy ở lần kiểm kế tiếp, xoá
   * bảng tạm; run không có worker sống (PAUSED/QUEUED/heartbeat quá hạn) thì dọn luôn tại đây. Xung đột luôn được chốt. Run đã kết thúc trả nguyên trạng.
   */
  async cancel(id: string) {
    const run = await this.findOrThrow(id);
    if (run.parentRunId) throw invalidState('Đợt đơn vị tính con dừng cùng đợt thuốc, không dừng riêng');
    const finishedAt = new Date();
    const { count } = await this.prisma.drugSyncRun.updateMany({
      where: { id, status: { in: OPEN_STATUSES } },
      data: { status: 'CANCELLED', finishedAt, resumeStatus: null, pausedAt: null },
    });
    if (count) {
      await this.prisma.drugSyncRun.updateMany({
        where: { parentRunId: id, status: { in: OPEN_STATUSES } },
        data: { status: 'CANCELLED', finishedAt },
      });
      // Worker còn sống (heartbeat mới) thì để worker tự dọn bảng tạm; không thì dọn tại đây.
      const workerAlive =
        (run.status === 'FETCHING' || run.status === 'APPLYING') &&
        !!run.heartbeatAt &&
        Date.now() - run.heartbeatAt.getTime() < STALE_HEARTBEAT_MINUTES * 60_000;
      if (!workerAlive) await this.prisma.drugSyncItem.deleteMany({ where: { runId: id } });
      // Chốt xung đột (idempotent): worker đang thoát cũng chốt lại, kết quả như nhau.
      if (run.kind !== 'UNITS') await this.apply.snapshotQuietly(id);
    }
    return this.get(id);
  }
}
