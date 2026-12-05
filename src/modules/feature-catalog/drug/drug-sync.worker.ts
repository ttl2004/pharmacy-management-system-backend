import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { DqgRuntimeSettingsService } from 'src/providers/csdl-duoc/dqg-runtime-settings.service';
import { Cron, SchedulerRegistry } from '@nestjs/schedule';
import { DrugSyncKind, DrugSyncRun, Prisma } from '@prisma/client';
import { CronJob } from 'cron';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import {
  actorIdOfRun,
  ApplyContext,
  auditActorOfRun,
  BatchStats,
  DrugSyncApplyService,
  settleBatch,
} from './drug-sync-apply.service';
import { DrugSyncRunService, OPEN_STATUSES, RUNNING_STATUSES } from './drug-sync-run.service';
import { CsdlDuocHttpError } from 'src/providers/csdl-duoc/csdl-duoc-http.client';
import {
  CSDL_DUOC_PAGE_SIZE as DRUG_PAGE_SIZE,
  CsdlDuocCatalogClient,
  CsdlDuocDrug,
  CsdlDuocDrugPageFilter as DrugPageFilter,
} from 'src/providers/csdl-duoc/csdl-duoc-catalog.client';
import { DqgAccountService } from 'src/providers/csdl-duoc/dqg-account.service';
import { CorpusExportTrigger } from '../../feature-assistant/corpus/corpus-export-trigger.service';
import { betterDuplicate, CODE_MAX_LENGTH, hashSourceDrug, mapSourceDrug, StagedDrug } from './drug-sync.mapper';
import { MAX_WARNINGS, RunInterruptedError, STALE_HEARTBEAT_MINUTES, WarningSink } from './drug-sync.shared';
import { NationalCatalogSyncService, NationalLookups, NationalSyncOutcome } from './national-catalog-sync.service';

const TZ = 'Asia/Ho_Chi_Minh';
const HEARTBEAT_INTERVAL_MS = 30_000;
const DAY_MS = 86_400_000;
const INCREMENTAL_CRON = '0 0 1 * * *';
const FULL_CRON = '0 0 2 * * 0';

/**
 * Hợp trang đã xong từ cột `donePages` và từ bảng tạm (đợt cũ chưa có cột, hoặc cột mới chỉ có trang tải sau).
 * `derived` = bảng tạm bổ sung thêm trang so với cột → cần ghi lại cột cho đủ.
 */
export function mergeDonePages(
  column: readonly number[],
  staged: readonly number[],
): { pages: number[]; derived: boolean } {
  const all = new Set(column);
  for (const page of staged) all.add(page);
  return { pages: [...all].sort((a, b) => a - b), derived: all.size > new Set(column).size };
}

/**
 * Worker đồng bộ CSDL Dược chạy nền: mỗi 10 s nhặt run QUEUED (hoặc run treo, `heartbeatAt` cũ hơn 5 phút) rồi chạy
 * đủ các bước danh mục phụ → tải các trang → áp vào `drugs`. Một instance BE: cờ trong process + câu `UPDATE … RETURNING`
 * có điều kiện để giành run. Lịch tự động (01:00 INCREMENTAL, 02:00 Chủ nhật FULL) luôn được đăng ký, mỗi lần nổ đọc
 * cờ `dqg.sync_cron_enabled` trong cấu hình hệ thống (mặc định tắt) rồi mới tạo run.
 */
@Injectable()
export class DrugSyncWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DrugSyncWorker.name);
  private readonly cronNames: string[] = [];
  /** Cờ trong process: đang chạy một run. */
  private busy = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CsdlDuocCatalogClient,
    private readonly accounts: DqgAccountService,
    private readonly national: NationalCatalogSyncService,
    private readonly apply: DrugSyncApplyService,
    private readonly runs: DrugSyncRunService,
    private readonly registry: SchedulerRegistry,
    private readonly dqgSettings: DqgRuntimeSettingsService,
    // `?` chỉ để test dựng worker bằng tay; trong app Nest vẫn bắt buộc có provider.
    private readonly corpusTrigger?: CorpusExportTrigger,
  ) {}

  onApplicationBootstrap(): void {
    this.logger.log('Lịch đồng bộ CSDL Dược: đăng ký sẵn, cờ bật/tắt đọc từ cấu hình hệ thống (dqg.sync_cron_enabled)');
    this.register('drug-sync-incremental', INCREMENTAL_CRON, 'INCREMENTAL');
    this.register('drug-sync-full', FULL_CRON, 'FULL');
  }

  onModuleDestroy(): void {
    for (const name of this.cronNames) {
      if (this.registry.doesExist?.('cron', name)) this.registry.deleteCronJob(name);
    }
  }

  private register(name: string, expression: string, kind: DrugSyncKind): void {
    const job = CronJob.from({
      cronTime: expression,
      onTick: () => void this.schedule(kind),
      start: true,
      timeZone: TZ,
    });
    this.registry.addCronJob(name, job);
    this.cronNames.push(name);
    this.logger.log(`Đã đăng ký lịch đồng bộ CSDL Dược ${kind}: "${expression}" (giờ ${TZ})`);
  }

  /** Cron: tạo run do hệ thống khởi tạo; đang có run chạy thì bỏ lượt. */
  private async schedule(kind: DrugSyncKind): Promise<void> {
    try {
      if (!(await this.dqgSettings.get()).syncCronEnabled) {
        this.logger.debug(`Bỏ qua đồng bộ ${kind} theo lịch: cờ lịch tự động đang tắt`);
        return;
      }
      await this.runs.create({ kind }, null);
    } catch (error) {
      if (error instanceof ErrorException && error.errorCode === ErrorCode.DRUG_SYNC_IN_PROGRESS) {
        this.logger.warn(`Bỏ lượt đồng bộ ${kind} theo lịch: đang có run khác chạy`);
      } else {
        this.logger.error(`Không tạo được run đồng bộ ${kind} theo lịch`, error as Error);
      }
    }
  }

  /** Mỗi 10 s: nhặt một run chờ hoặc run treo và chạy. */
  @Cron('*/10 * * * * *')
  async poll(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const run = await this.claim();
      if (run) await this.execute(run);
    } catch (error) {
      this.logger.error('Worker đồng bộ CSDL Dược lỗi', error as Error);
    } finally {
      this.busy = false;
    }
  }

  /** Giành một run QUEUED (chuyển FETCHING) hoặc run treo (giữ nguyên trạng thái, làm mới heartbeat). */
  private async claim(): Promise<DrugSyncRun | null> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE "drug_sync_runs" SET
        "status" = CASE WHEN "status" = 'QUEUED' THEN 'FETCHING'::"DrugSyncStatus" ELSE "status" END,
        "startedAt" = COALESCE("startedAt", now()),
        "heartbeatAt" = now()
      WHERE "id" = (
        SELECT "id" FROM "drug_sync_runs"
        WHERE "parentRunId" IS NULL
          AND ("status" = 'QUEUED'
            OR ("status" IN ('FETCHING', 'APPLYING')
                AND ("heartbeatAt" IS NULL OR "heartbeatAt" < now() - make_interval(mins => ${STALE_HEARTBEAT_MINUTES}::int))))
        ORDER BY "createdAt" LIMIT 1
        FOR UPDATE SKIP LOCKED)
      RETURNING "id"`;
    if (!rows.length) return null;
    return this.prisma.drugSyncRun.findUnique({ where: { id: rows[0].id } });
  }

  /** Cảnh báo đã lưu của run (tiếp tục sau tạm dừng): lấy từ bảng đầy đủ, run quá cũ chưa backfill thì từ cột Json. */
  private async loadWarningLines(run: DrugSyncRun): Promise<string[]> {
    const rows = await this.prisma.drugSyncRunWarning.findMany({
      where: { runId: run.id },
      orderBy: { id: 'asc' },
      take: MAX_WARNINGS,
      select: { message: true },
    });
    if (rows.length) return rows.map((r) => r.message);
    return Array.isArray(run.warnings) ? run.warnings.map(String) : [];
  }

  /** Ghi cảnh báo còn chờ; lỗi chỉ ghi log (cảnh báo còn trong bộ nhớ, lần flush sau thử lại). */
  private async flushQuietly(warnings: WarningSink, runId: string): Promise<void> {
    await warnings
      .flush(this.prisma, runId)
      .catch((e: unknown) => this.logger.warn(`Không ghi được cảnh báo của run ${runId}: ${(e as Error).message}`));
  }

  private async execute(initial: DrugSyncRun): Promise<void> {
    const runId = initial.id;
    this.logger.log(`Bắt đầu run đồng bộ ${initial.kind} ${runId}`);
    const warnings = new WarningSink(await this.loadWarningLines(initial), initial.warningCount);
    // Làm mới heartbeat đều đặn cả khi một bước dài (danh mục phụ, giai đoạn cuối) không chạm run.
    // Giữ promise lần heartbeat gần nhất để đợi nó xong trước khi ghi `heartbeatAt = NULL` (tránh ghi đè muộn).
    let lastBeat: Promise<unknown> = Promise.resolve();
    const timer = setInterval(() => {
      lastBeat = this.prisma.drugSyncRun
        .updateMany({
          where: { id: runId, status: { in: ['FETCHING', 'APPLYING'] } },
          data: { heartbeatAt: new Date() },
        })
        .catch(() => undefined);
    }, HEARTBEAT_INTERVAL_MS);
    try {
      const account = await this.accounts.getChainAccount();
      if (!account) {
        throw new ErrorException({
          code: ErrorCode.DQG_ACCOUNT_NOT_CONFIGURED,
          message: 'Chưa có tài khoản chuỗi CSDL Dược: kết nối tài khoản ở màn Kết nối CSDL Dược trước khi đồng bộ',
        });
      }
      const stamp = initial.startedAt ?? new Date();
      const ctx = {
        run: initial,
        stamp,
        actor: auditActorOfRun(initial.createdBy),
        actorId: actorIdOfRun(initial.createdBy),
        warnings,
      };

      if (initial.kind === 'UNITS') {
        // recordUnits chạy trong transaction nạp đơn vị: huỷ/lỗi thì không tạo/ghép đơn vị nào.
        const outcome = await this.national.syncAll((tx, o) => this.recordUnits(runId, o, tx));
        this.addUnitWarnings(outcome, warnings);
      } else {
        // Đồng bộ đơn vị tính chạy trước, ghi thành một dòng lịch sử con. Tiếp tục sau tạm dừng thì bỏ qua nếu đã xong.
        await this.syncUnitsChild(initial);
        await this.assertRunning(runId);
        const lookups = await this.national.loadLookups();
        const unknownUnits = new Set<string>();
        // Tải từng trang và kiểm tra / ghi ngay vào hệ thống để xem real-time (không chờ tải xong toàn bộ).
        if (initial.status !== 'APPLYING') {
          await this.fetchPhase(ctx, account.id, lookups, unknownUnits);
        }
        const moved = await this.prisma.drugSyncRun.updateMany({
          where: { id: runId, status: { in: ['FETCHING', 'APPLYING'] } },
          data: { status: 'APPLYING', heartbeatAt: new Date() },
        });
        if (!moved.count) throw new RunInterruptedError();
        ctx.run = await this.prisma.drugSyncRun.findUniqueOrThrow({ where: { id: runId } });
        // Chỉ xử lý nốt nếu có dòng staging chưa ghi (run cũ tạm dừng trước khi đổi sang cuốn chiếu).
        await this.apply.applyUnrecorded(ctx, lookups.unitCodes, unknownUnits);
      }
      await this.apply.finalize(ctx);
      await this.clearStaging(runId);
      this.logger.log(`Run đồng bộ ${initial.kind} ${runId} thành công`);
      // Đồng bộ đơn vị không đổi nội dung corpus chatbot.
      if (initial.kind !== 'UNITS') this.corpusTrigger?.request('drug-sync');
    } catch (error) {
      // Dừng timer ngay để heartbeat không ghi đè trong lúc dọn dẹp chậm bên dưới.
      clearInterval(timer);
      if (error instanceof RunInterruptedError) {
        await this.settleInterrupted(runId, initial.kind, warnings, lastBeat);
      } else if (this.shouldPauseOnConnectionLoss(initial, error)) {
        await this.pauseOnConnectionLoss(initial, error, warnings, lastBeat);
      } else {
        await this.markFailed(runId, error, warnings);
        if (initial.kind !== 'UNITS') await this.apply.snapshotQuietly(runId);
      }
    } finally {
      clearInterval(timer);
    }
  }

  /**
   * Mất kết nối CSDL Dược (hết lượt thử lại: mạng đứt, timeout, 429/5xx) giữa chừng: đợt thuốc do NGƯỜI BẤM được tự tạm
   * dừng để bấm "Tiếp tục" khi mạng lại, thay vì thất bại và phải tải lại từ đầu. Đợt do lịch tự động (không có người để
   * bấm tiếp tục, lại chặn các lượt lịch sau) và đợt đơn vị tính (không tạm dừng được) vẫn thất bại như cũ. Lỗi tài khoản
   * (chưa có tài khoản, bị từ chối đăng nhập) không phải mất kết nối nên cũng thất bại.
   */
  private shouldPauseOnConnectionLoss(run: DrugSyncRun, error: unknown): boolean {
    return run.kind !== 'UNITS' && run.createdBy !== null && isConnectionLoss(error);
  }

  private async pauseOnConnectionLoss(
    run: DrugSyncRun,
    error: unknown,
    warnings: WarningSink,
    lastBeat: Promise<unknown>,
  ): Promise<void> {
    const detail = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    const message = `Mất kết nối CSDL Dược nên đợt đã tự tạm dừng, dữ liệu đã tải được giữ nguyên. Kiểm tra kết nối rồi bấm "Tiếp tục". Chi tiết: ${detail}`;
    this.logger.warn(`Run đồng bộ ${run.id} mất kết nối CSDL Dược, tự tạm dừng: ${detail}`);
    await this.prisma.$executeRaw`
      UPDATE "drug_sync_runs"
      SET "resumeStatus" = "status", "status" = 'PAUSED', "pausedAt" = now(), "heartbeatAt" = NULL, "error" = ${message}
      WHERE "id" = ${run.id}::uuid AND "status" IN ('FETCHING', 'APPLYING') AND "parentRunId" IS NULL`;
    // Dù vừa tạm dừng hay đã bị huỷ từ ngoài, để đúng nhánh dọn dẹp xử lý theo trạng thái thật.
    await this.settleInterrupted(run.id, run.kind, warnings, lastBeat);
  }

  /** Run bị huỷ/tạm dừng giữa chừng: tuỳ trạng thái thật mà giữ hoặc dọn bảng tạm. */
  async settleInterrupted(
    runId: string,
    kind: DrugSyncKind,
    warnings: WarningSink,
    lastBeat: Promise<unknown> = Promise.resolve(),
  ): Promise<void> {
    const current = await this.prisma.drugSyncRun.findUnique({ where: { id: runId }, select: { status: true } });
    // Lưu lại các cảnh báo đã gom tới thời điểm dừng/tạm dừng.
    await this.flushQuietly(warnings, runId);
    await this.prisma.drugSyncRun
      .updateMany({ where: { id: runId }, data: { warnings: warnings.toArray() } })
      .catch(() => undefined);
    let status = current?.status;
    if (status && RUNNING_STATUSES.includes(status)) {
      // Người dùng đã bấm Tiếp tục trong lúc worker còn đang thoát: giữ bảng tạm, để lượt poll sau nhặt lại ngay.
      await lastBeat.catch(() => undefined);
      const { count } = await this.prisma.drugSyncRun
        .updateMany({ where: { id: runId, status: { in: ['FETCHING', 'APPLYING'] } }, data: { heartbeatAt: null } })
        .catch(() => ({ count: 1 }));
      if (count) {
        this.logger.log(`Run đồng bộ ${runId} đã được tiếp tục trong lúc dừng, chờ nhặt lại`);
        return;
      }
      // Trạng thái đổi tiếp (huỷ/tạm dừng) giữa hai câu lệnh: đọc lại để xử lý đúng.
      status = (await this.prisma.drugSyncRun.findUnique({ where: { id: runId }, select: { status: true } }))?.status;
      if (status && RUNNING_STATUSES.includes(status)) return;
    }
    if (status === 'PAUSED') {
      // Giữ bảng tạm để tiếp tục đúng chỗ.
      this.logger.log(`Run đồng bộ ${runId} đã tạm dừng`);
      if (kind !== 'UNITS') await this.apply.snapshotQuietly(runId);
    } else {
      this.logger.log(`Run đồng bộ ${runId} đã bị huỷ`);
      await this.clearStaging(runId);
      if (kind !== 'UNITS') await this.apply.snapshotQuietly(runId);
    }
  }

  /** Cảnh báo danh mục phụ có dòng không còn trong nguồn (đã đặt INACTIVE). */
  private addUnitWarnings(outcome: NationalSyncOutcome, warnings: WarningSink): void {
    const removed = Object.entries(outcome.catalogs)
      .filter(([, c]) => (c?.deactivated ?? 0) > 0)
      .map(([kind, c]) => `${kind}: ${c.deactivated}`);
    if (removed.length)
      warnings.add(`Danh mục phụ có dòng không còn trong nguồn (đã đặt INACTIVE) - ${removed.join(', ')}`);
  }

  /** Ghi số liệu + danh sách đơn vị vào run UNITS (đứng riêng hoặc con) trong transaction `tx` (cùng nạp đơn vị); run không còn FETCHING thì dừng. */
  private async recordUnits(runId: string, outcome: NationalSyncOutcome, tx: Prisma.TransactionClient): Promise<void> {
    const { count } = await tx.drugSyncRun.updateMany({
      where: { id: runId, status: 'FETCHING' },
      data: {
        total: outcome.units.total,
        inserted: outcome.units.inserted,
        updated: outcome.units.updated,
        unchanged: outcome.units.unchanged,
        deactivated: outcome.units.deactivated,
        unitsLinked: outcome.seeded.linked,
        unitsCreated: outcome.seeded.created,
        heartbeatAt: new Date(),
      },
    });
    if (!count) throw new RunInterruptedError();
    await tx.drugSyncRunItem.deleteMany({ where: { runId } });
    if (outcome.unitItems.length) {
      await tx.drugSyncRunItem.createMany({
        data: outcome.unitItems.map((item) => ({
          runId,
          entity: 'UNIT' as const,
          action: item.action,
          code: item.code,
          unitMapping: item.unitMapping ?? null,
        })),
      });
    }
  }

  /**
   * Bước đơn vị tính của đợt thuốc: tạo một run UNITS con (không qua `create()` để khỏi dính 1608). Đã có con SUCCEEDED
   * (tiếp tục sau tạm dừng) thì bỏ qua; con kẹt do server chết thì đánh FAILED rồi tạo con mới. Lỗi → con FAILED và
   * ném tiếp để đợt thuốc FAILED.
   */
  private async syncUnitsChild(parent: DrugSyncRun): Promise<void> {
    const done = await this.prisma.drugSyncRun.count({
      where: { parentRunId: parent.id, kind: 'UNITS', status: 'SUCCEEDED' },
    });
    if (done) return;
    await this.prisma.drugSyncRun.updateMany({
      where: { parentRunId: parent.id, kind: 'UNITS', status: { in: OPEN_STATUSES } },
      data: { status: 'FAILED', error: 'Bị gián đoạn, đã chạy lại', finishedAt: new Date() },
    });
    const startedAt = new Date();
    const child = await this.prisma.drugSyncRun.create({
      data: {
        kind: 'UNITS',
        status: 'FETCHING',
        parentRunId: parent.id,
        startedAt,
        createdBy: parent.createdBy,
      },
    });
    const warnings = new WarningSink();
    try {
      const outcome = await this.national.syncAll((tx, o) => this.recordUnits(child.id, o, tx));
      this.addUnitWarnings(outcome, warnings);
      await this.apply.finalize({
        run: child,
        stamp: startedAt,
        actor: auditActorOfRun(child.createdBy),
        actorId: actorIdOfRun(child.createdBy),
        warnings,
      });
    } catch (error) {
      if (error instanceof RunInterruptedError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      await this.flushQuietly(warnings, child.id);
      await this.prisma.drugSyncRun
        .updateMany({
          where: { id: child.id, status: { in: OPEN_STATUSES } },
          data: {
            status: 'FAILED',
            error: message.slice(0, 2000),
            finishedAt: new Date(),
            warnings: warnings.toArray(),
          },
        })
        .catch(() => undefined);
      throw new Error(`Đồng bộ đơn vị tính thất bại: ${message}`, { cause: error });
    }
  }

  /** Giai đoạn tải & ghi cuốn chiếu từng trang (song song tải tối đa `dqg.sync_concurrency`, ghi ngay khi có trang). */
  private async fetchPhase(
    ctx: ApplyContext,
    accountId: string,
    lookups: NationalLookups,
    unknownUnits: Set<string>,
  ): Promise<void> {
    const { run, warnings } = ctx;
    const filter = await this.resolveFilter(run, warnings);
    // Trang đã xong lấy từ cột `donePages`; run cũ (chưa có cột này) thì suy từ bảng tạm.
    // Luôn hợp cả bảng tạm: đợt cũ có cột rỗng/thiếu trang; thiếu thì ghi luôn tập đầy đủ vào cột cho lần sau.
    const staged = await this.prisma.drugSyncItem.groupBy({ by: ['page'], where: { runId: run.id } });
    const merged = mergeDonePages(
      run.donePages,
      staged.map((row) => row.page),
    );
    const donePages = new Set(merged.pages);
    await this.prisma.drugSyncRun.updateMany({
      where: { id: run.id },
      data: {
        pagesDone: run.pagesTotal > 0 ? Math.min(donePages.size, run.pagesTotal) : donePages.size,
        ...(merged.derived ? { donePages: { set: merged.pages } } : {}),
      },
    });
    // Nếu đang tiếp tục từ đợt từng tải staging mà chưa ghi (phiên bản cũ), áp ngay phần đó trước khi tải trang mới.
    if (donePages.size > 0) await this.apply.applyUnrecorded(ctx, lookups.unitCodes, unknownUnits);

    let pagesTotal = run.pagesTotal;
    let total = run.total;
    if (!(total > 0 && pagesTotal > 0)) {
      // Trang 1 cho biết tổng; kiểm rào 10% sớm rồi mới ghi trang 1 (cùng transaction với tổng để resume không lệch).
      const first = await this.catalog.fetchDrugPage(accountId, 1, filter);
      if (first.total === 0 && run.kind === 'FULL') {
        throw new ErrorException({
          code: ErrorCode.DRUG_SOURCE_UNAVAILABLE,
          message: 'Nguồn CSDL Dược trả danh mục rỗng, huỷ đồng bộ',
        });
      }
      await this.apply.assertSourceTotalNotSuspicious(run, first.total);
      total = run.limit ? Math.min(first.total, run.limit) : first.total;
      pagesTotal = Math.ceil(total / DRUG_PAGE_SIZE);
      await this.processPage(ctx, 1, first.data, lookups, unknownUnits, { total, pagesTotal });
      donePages.add(1);
    }

    const pages: number[] = [];
    for (let page = 1; page <= pagesTotal; page++) if (!donePages.has(page)) pages.push(page);

    const { syncConcurrency: concurrency } = await this.dqgSettings.get();
    let next = 0;
    let failure: unknown = null;
    const loop = async (): Promise<void> => {
      while (failure === null) {
        const page = pages[next++];
        if (page === undefined) return;
        try {
          await this.assertRunning(run.id);
          const result = await this.catalog.fetchDrugPage(accountId, page, filter);
          await this.processPage(ctx, page, result.data, lookups, unknownUnits);
        } catch (error) {
          failure ??= error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, pages.length) }, loop));
    if (failure !== null) throw failure as Error;

    await warnings.flush(this.prisma, run.id);
    await this.prisma.drugSyncRun.updateMany({ where: { id: run.id }, data: { warnings: warnings.toArray() } });
    // Không limit: phải nhận đủ số thuốc nguồn báo (staging thật + id trùng bị lọc), và `total` không đổi giữa lúc tải.
    if (!run.limit) {
      const [stagingCount, fresh, latest] = await Promise.all([
        this.prisma.drugSyncItem.count({ where: { runId: run.id } }),
        this.prisma.drugSyncRun.findUniqueOrThrow({ where: { id: run.id }, select: { duplicates: true } }),
        this.catalog.fetchDrugPage(accountId, 1, filter),
      ]);
      if (latest.total !== total) {
        throw new ErrorException({
          code: ErrorCode.DRUG_SOURCE_UNAVAILABLE,
          message: `Nguồn thay đổi trong lúc tải (tổng ${total} → ${latest.total}), chạy lại`,
        });
      }
      if (stagingCount + fresh.duplicates < total) {
        throw new ErrorException({
          code: ErrorCode.DRUG_SOURCE_UNAVAILABLE,
          message: `Nguồn CSDL Dược báo ${total} thuốc nhưng chỉ nhận được ${stagingCount + fresh.duplicates} (đã lưu ${stagingCount}, id trùng ${fresh.duplicates}), không áp dữ liệu thiếu`,
        });
      }
    }
  }

  /** Mốc `last_update_from` của INCREMENTAL (ngày của lần FULL/INCREMENTAL thành công gần nhất − 1); không có thì tải như FULL. */
  private async resolveFilter(run: DrugSyncRun, warnings: WarningSink): Promise<DrugPageFilter> {
    if (run.kind !== 'INCREMENTAL') return {};
    let from = run.updatedFrom;
    if (!from) {
      const last = await this.prisma.drugSyncRun.findFirst({
        where: { status: 'SUCCEEDED', kind: { in: ['FULL', 'INCREMENTAL'] }, limit: null, startedAt: { not: null } },
        orderBy: { startedAt: 'desc' },
        select: { startedAt: true },
      });
      if (!last?.startedAt) {
        warnings.add('Chưa có lần đồng bộ thành công trước đó: tải toàn bộ như FULL (không chuyển INACTIVE)');
        return {};
      }
      from = new Date(last.startedAt.getTime() - DAY_MS);
      await this.prisma.drugSyncRun.updateMany({ where: { id: run.id }, data: { updatedFrom: from } });
    }
    return { lastUpdateFrom: from.toISOString().slice(0, 10) };
  }

  /**
   * Map + lọc trùng id + lưu checkpoint bảng tạm + kiểm tra quy tắc L/P/S và ghi thẳng vào `drugs` / `drug_sync_run_items`
   * trong MỘT transaction ngắn (~50 thuốc/trang), để người dùng thấy dữ liệu cập nhật real-time ngay từ trang 1.
   */
  private async processPage(
    ctx: ApplyContext,
    page: number,
    data: CsdlDuocDrug[],
    lookups: NationalLookups,
    unknownUnits: Set<string>,
    meta?: { total: number; pagesTotal: number },
  ): Promise<void> {
    const { run, warnings } = ctx;
    // `limit`: chỉ giữ đủ số thuốc yêu cầu, cắt phần dư của trang cuối.
    const kept = run.limit ? data.slice(0, Math.max(0, run.limit - (page - 1) * DRUG_PAGE_SIZE)) : data;
    const pageWarnings: string[] = [];
    let duplicates = 0;
    const rows = new Map<string, { staged: StagedDrug; hash: string }>();
    // Trả về true nếu bản mới thắng; ghi cảnh báo + đếm cho bản thua.
    const pick = (current: StagedDrug | undefined, staged: StagedDrug): boolean => {
      if (!current) return true;
      duplicates++;
      const wins = betterDuplicate(staged, current);
      const [keep, drop] = wins ? [staged, current] : [current, staged];
      pageWarnings.push(`Trùng id ${staged.columns.code}: giữ "${keep.columns.name}", loại "${drop.columns.name}"`);
      return wins;
    };
    for (const raw of kept) {
      if (raw.id.length > CODE_MAX_LENGTH) pageWarnings.push(`Cắt id ${raw.id} xuống ${CODE_MAX_LENGTH} ký tự`);
      const staged = mapSourceDrug(raw, lookups);
      if (pick(rows.get(staged.columns.code)?.staged, staged)) {
        rows.set(staged.columns.code, { staged, hash: hashSourceDrug(staged) });
      }
    }

    let committed: { warnings: string[]; unknownUnits: string[] } = { warnings: [], unknownUnits: [] };
    await this.prisma.$transaction(
      async (tx) => {
        committed = { warnings: [], unknownUnits: [] };
        await lockAdvisoryKeys(tx, [`drug-sync-stage:${run.id}`]);
        const codes = [...rows.keys()];
        const existing = codes.length
          ? await tx.drugSyncItem.findMany({
              where: { runId: run.id, code: { in: codes } },
              select: { code: true, payload: true },
            })
          : [];
        const current = new Map(existing.map((e) => [e.code, e.payload as unknown as StagedDrug]));
        const fresh: Prisma.DrugSyncItemCreateManyInput[] = [];
        const replaced: { code: string; payload: Prisma.JsonValue; hash: string }[] = [];
        for (const [code, { staged, hash }] of rows) {
          const old = current.get(code);
          const input = { runId: run.id, code, page, payload: staged as unknown as Prisma.InputJsonValue, hash };
          if (!old) fresh.push(input);
          else if (pick(old, staged)) {
            await tx.drugSyncItem.update({
              where: { runId_code: { runId: run.id, code } },
              data: { page, payload: input.payload, hash },
            });
            replaced.push({ code, payload: input.payload as Prisma.JsonValue, hash });
          }
        }
        if (fresh.length) await tx.drugSyncItem.createMany({ data: fresh });

        // Ghi ngay các thuốc mới nhận của trang vào `drugs`, `drug_field_conflicts`, `drug_sync_run_items`.
        const freshRows = fresh.map((r) => ({ code: r.code, payload: r.payload as Prisma.JsonValue, hash: r.hash }));
        const stats = await this.apply.applyStagedRows(tx, ctx, freshRows, lookups.unitCodes, unknownUnits);
        let replacedStats: BatchStats | null = null;
        // Bản trùng id từ trang sau thắng bản cũ: cập nhật lại `drugs` nhưng không cộng trùng vào tổng số liệu/items.
        if (replaced.length) {
          replacedStats = await this.apply.applyStagedRows(tx, ctx, replaced, lookups.unitCodes, unknownUnits, {
            recordItems: false,
          });
        }

        // Trang đã có trong cột (ghi lại sau lỗi/tải trùng) thì không đẩy thêm và không cộng pagesDone.
        const stored = await tx.drugSyncRun.findUnique({ where: { id: run.id }, select: { donePages: true } });
        const already = stored?.donePages.includes(page) ?? false;
        // Cảnh báo của trang ghi cùng transaction với trang; trang đã ghi trước đó thì không ghi lại (tránh trùng).
        const batches = already ? [] : [stats, ...(replacedStats ? [replacedStats] : [])];
        const messages = already ? [] : [...pageWarnings, ...batches.flatMap((b) => b.warnings)];
        await warnings.writeInTx(tx, run.id, messages);
        committed = { warnings: messages, unknownUnits: batches.flatMap((b) => b.unknownUnits) };
        const { count: updated } = await tx.drugSyncRun.updateMany({
          where: { id: run.id, status: 'FETCHING' },
          data: {
            ...(already ? {} : { pagesDone: { increment: 1 }, donePages: { push: page } }),
            duplicates: { increment: duplicates },
            inserted: { increment: stats.inserted },
            updated: { increment: stats.updated },
            unchanged: { increment: stats.unchanged },
            promoted: { increment: stats.promoted },
            conflicts: { increment: stats.conflicts },
            heartbeatAt: new Date(),
            ...(meta ?? {}),
          },
        });
        if (!updated) throw new RunInterruptedError();
      },
      { timeout: 60_000 },
    );
    settleBatch(ctx, unknownUnits, committed);
  }

  /** Run phải còn FETCHING/APPLYING; đã bị huỷ (hoặc kết thúc) thì dừng. */
  private async assertRunning(runId: string): Promise<void> {
    const run = await this.prisma.drugSyncRun.findUnique({ where: { id: runId }, select: { status: true } });
    if (!run || (run.status !== 'FETCHING' && run.status !== 'APPLYING')) throw new RunInterruptedError();
  }

  private async markFailed(runId: string, error: unknown, warnings: WarningSink): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    this.logger.error(`Run đồng bộ ${runId} thất bại: ${message}`, error instanceof Error ? error.stack : undefined);
    await this.flushQuietly(warnings, runId);
    // Giữ bảng tạm để xem/resume thủ công; chỉ đổi trạng thái khi run còn chạy (không đè CANCELLED).
    const result = await this.prisma.drugSyncRun
      .updateMany({
        where: { id: runId, status: { in: ['QUEUED', 'FETCHING', 'APPLYING'] } },
        data: { status: 'FAILED', error: message.slice(0, 2000), finishedAt: new Date(), warnings: warnings.toArray() },
      })
      .catch(() => null);
    if (result?.count !== 0) return;
    // Run đã bị huỷ/kết thúc từ ngoài trong lúc lỗi: dọn bảng tạm (PAUSED/FAILED/đang chạy lại thì giữ).
    const status = (await this.prisma.drugSyncRun.findUnique({ where: { id: runId }, select: { status: true } }))
      ?.status;
    if (!status || status === 'CANCELLED' || status === 'SUCCEEDED') await this.clearStaging(runId);
  }

  private async clearStaging(runId: string): Promise<void> {
    try {
      await this.prisma.drugSyncItem.deleteMany({ where: { runId } });
    } catch (error) {
      this.logger.warn(`Không xoá được bảng tạm của run ${runId}: ${(error as Error).message}`);
    }
  }
}

/** Lỗi mất kết nối (kể cả bọc trong lỗi khác qua `cause`, như bước đơn vị tính của đợt thuốc). */
function isConnectionLoss(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current instanceof Error && depth < 5; depth++) {
    if (current instanceof CsdlDuocHttpError) return current.isTransient;
    current = current.cause;
  }
  return false;
}
