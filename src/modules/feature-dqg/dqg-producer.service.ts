import { Injectable, Logger } from '@nestjs/common';
import { DqgSubmission, DqgSubmissionStatus, Prisma, StockRefType } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import {
  DqgBranch,
  DqgPayload,
  DqgPayloadBuilder,
  DqgSlotBuild,
  hashPayload,
  toVietnamDateTime,
} from './dqg-payload.builder';

const SCAN_PAGE = 2000;
/**
 * Chỉ đọc movement đã "nguội" 30 s. `createdAt` của movement là giờ BẮT ĐẦU transaction kho (có thể kéo dài tới 20 s),
 * nên ngoài độ trễ này mỗi lượt quét còn đọc chồng lấn lại từ `con trỏ − 2 phút` (producer idempotent theo payloadHash).
 */
const SETTLE_MS = 30_000;
const OVERLAP_MS = 2 * 60_000;
const CURSOR_ID = 1;
const SCAN_LOCK_KEY = 'dqg-scan';
const SCAN_TX_TIMEOUT_MS = 10 * 60_000;

/** Hậu tố mã tham chiếu khi trùng mã của chứng từ khác, ổn định theo loại chứng từ gốc. */
const REF_TYPE_SUFFIX: Record<StockRefType, string> = {
  GOODS_RECEIPT: '-NH',
  ORDER: '-XH',
  STOCK_TRANSFER: '-CK',
  STOCK_ADJUSTMENT: '-DC',
  OPENING_STOCK: '-TD',
};

/** Phiếu đã gửi và chưa có kết quả: movement mới chỉ đánh dấu `dirty`, dựng lại khi có kết quả. */
const IN_FLIGHT: DqgSubmissionStatus[] = ['SENDING', 'ACCEPTED'];
const UNSENT: DqgSubmissionStatus[] = ['PENDING', 'SKIPPED'];

interface ScanRow {
  id: string;
  createdAt: Date;
  branchId: string;
  refType: StockRefType;
  refId: string;
}

export interface DqgScanResult {
  movements: number;
  groups: number;
}

/**
 * Producer: quét `stock_movements` mới (con trỏ `dqg_cursor`) của các chi nhánh đang kết nối, gom theo chứng từ gốc rồi
 * ghi/cập nhật `dqg_submissions`. Không động tới service nghiệp vụ kho/bán hàng — chỉ đọc sổ kho.
 */
@Injectable()
export class DqgProducerService {
  private readonly logger = new Logger(DqgProducerService.name);
  /** Cờ trong process: cron và `POST /dqg/submissions/scan` không chạy chồng. */
  private scanning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly builder: DqgPayloadBuilder,
  ) {}

  async scan(): Promise<DqgScanResult> {
    const result: DqgScanResult = { movements: 0, groups: 0 };
    if (this.scanning) return result;
    this.scanning = true;
    try {
      // Khoá advisory `dqg-scan` (giữ tới hết transaction): nhiều instance / rewindCursor không chạy chồng lượt quét.
      return await this.prisma.$transaction(
        async (tx) => {
          const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>(
            Prisma.sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${SCAN_LOCK_KEY}, 0)) AS "locked"`,
          );
          if (!locked) return result;
          return this.scanLocked(tx, result);
        },
        { timeout: SCAN_TX_TIMEOUT_MS, maxWait: 10_000 },
      );
    } finally {
      this.scanning = false;
    }
  }

  /** Kéo con trỏ về `mark` (chạy dưới khoá quét: chờ lượt quét đang chạy xong, không ghi đè giữa chừng). */
  async rewindCursor(mark: Date): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        await lockAdvisoryKeys(tx, [SCAN_LOCK_KEY]);
        const cursor = await tx.dqgCursor.upsert({ where: { id: CURSOR_ID }, create: {}, update: {} });
        if (cursor.lastCreatedAt && cursor.lastCreatedAt > mark) {
          await tx.dqgCursor.update({ where: { id: CURSOR_ID }, data: { lastCreatedAt: mark, lastId: null } });
        }
      },
      { timeout: SCAN_TX_TIMEOUT_MS, maxWait: SCAN_TX_TIMEOUT_MS },
    );
  }

  private async scanLocked(tx: Prisma.TransactionClient, result: DqgScanResult): Promise<DqgScanResult> {
    const branches = await this.connectedBranches();
    if (!branches.size) return result;
    const earliest = Math.min(...[...branches.values()].map((b) => b.connectedAt.getTime()));
    const upper = new Date(Date.now() - SETTLE_MS);

    const cursor = await tx.dqgCursor.upsert({ where: { id: CURSOR_ID }, create: {}, update: {} });
    let stored = cursor.lastCreatedAt ? { createdAt: cursor.lastCreatedAt, id: cursor.lastId } : null;
    // Đọc chồng lấn: lùi 2 phút so với con trỏ (không dưới mốc kết nối sớm nhất).
    const from = new Date(Math.max(earliest, stored ? stored.createdAt.getTime() - OVERLAP_MS : earliest));
    let page: { createdAt: Date; id: string } | null = null;

    for (;;) {
      const rows: ScanRow[] = await this.prisma.stockMovement.findMany({
        where: {
          branchId: { in: [...branches.keys()] },
          createdAt: { gte: from, lt: upper },
          ...(page
            ? { OR: [{ createdAt: { gt: page.createdAt } }, { createdAt: page.createdAt, id: { gt: page.id } }] }
            : {}),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: SCAN_PAGE,
        select: { id: true, createdAt: true, branchId: true, refType: true, refId: true },
      });
      if (!rows.length) break;

      const groups = new Map<string, { branch: DqgBranch; refType: StockRefType; refId: string }>();
      for (const row of rows) {
        const branch = branches.get(row.branchId)!;
        if (row.createdAt < branch.connectedAt) continue;
        groups.set(`${row.branchId}|${row.refType}|${row.refId}`, { branch, refType: row.refType, refId: row.refId });
      }
      // Lỗi một chứng từ thì dừng (con trỏ chưa qua lượt này): lần quét sau làm lại, không bỏ sót phiếu.
      for (const group of groups.values()) await this.refreshGroup(group.branch, group.refType, group.refId);

      const tail = rows[rows.length - 1];
      page = { createdAt: tail.createdAt, id: tail.id };
      const ahead =
        !stored ||
        tail.createdAt > stored.createdAt ||
        (tail.createdAt.getTime() === stored.createdAt.getTime() && (!stored.id || tail.id > stored.id));
      if (ahead) {
        stored = { createdAt: tail.createdAt, id: tail.id };
        await tx.dqgCursor.update({
          where: { id: CURSOR_ID },
          data: { lastCreatedAt: tail.createdAt, lastId: tail.id },
        });
      }
      result.movements += rows.length;
      result.groups += groups.size;
      if (rows.length < SCAN_PAGE) break;
    }
    if (result.groups) this.logger.log(`Quét sổ kho: ${result.movements} movement, ${result.groups} chứng từ`);
    return result;
  }

  /** Dựng lại các phiếu của một chứng từ gốc rồi đồng bộ vào hàng đợi. Idempotent (so sánh `payloadHash`). */
  async refreshGroup(branch: DqgBranch, refType: StockRefType, refId: string): Promise<void> {
    const builds = await this.builder.buildGroup(branch, refType, refId);
    for (const build of builds) await this.upsert(branch.id, refType, refId, build);
  }

  /** Chi nhánh đang kết nối (đủ thông tin dựng phiếu), không có thì null. */
  async findLinkedBranch(branchId: string): Promise<DqgBranch | null> {
    return (await this.connectedBranches(branchId)).get(branchId) ?? null;
  }

  private async connectedBranches(onlyId?: string): Promise<Map<string, DqgBranch>> {
    const rows = await this.prisma.branchDqgConnection.findMany({
      where: { disconnectedAt: null, branch: { isDeleted: false }, ...(onlyId ? { branchId: onlyId } : {}) },
      select: { branchId: true, connectedAt: true, branch: { select: { code: true } } },
    });
    return new Map(
      rows.map((row) => [row.branchId, { id: row.branchId, code: row.branch.code, connectedAt: row.connectedAt }]),
    );
  }

  /**
   * Chưa có → PENDING (hoặc SKIPPED nếu không còn dòng hợp lệ). Chưa gửi → ghi đè payload. Đang gửi/chờ kết quả →
   * `dirty`. Đã có kết quả → payload đổi thì gửi lại (PENDING, tính từ đầu), giống thì thôi. Mã tham chiếu trùng với
   * chứng từ khác thì thêm hậu tố theo loại chứng từ. Phiếu đã COMPLETED mà nay ròng 0 → phiếu bù ngược chiều.
   */
  private async upsert(branchId: string, refType: StockRefType, refId: string, original: DqgSlotBuild): Promise<void> {
    const build = await this.withFreeReference(branchId, refType, refId, original);
    if (!build) return;
    const where = {
      branchId_kind_referenceNumber: { branchId, kind: build.kind, referenceNumber: build.referenceNumber },
    };
    const payloadHash = build.payload ? hashPayload(build.payload) : null;
    const content = {
      payload: build.payload ? (build.payload as unknown as Prisma.InputJsonObject) : Prisma.DbNull,
      payloadHash,
      warnings: build.warnings,
      status: build.payload ? ('PENDING' as const) : ('SKIPPED' as const),
    };

    // Trạng thái có thể đổi (worker) giữa lúc đọc và ghi: update có điều kiện, lệch thì đọc lại.
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await this.prisma.dqgSubmission.findUnique({ where });
      if (!existing) {
        try {
          await this.prisma.dqgSubmission.create({
            data: {
              branchId,
              kind: build.kind,
              reason: build.reason,
              slot: build.slot,
              refType,
              refId,
              referenceNumber: build.referenceNumber,
              ...content,
            },
          });
          return;
        } catch (error) {
          if ((error as { code?: string }).code === 'P2002') continue;
          throw error;
        }
      }

      // Phần đã gửi (COMPLETED) mà nay không còn dòng nào: bù ngược chiều thay vì để sandbox giữ số cũ.
      const compensate = !build.payload && existing.completedPayload !== null && !IN_FLIGHT.includes(existing.status);
      let count: number;
      if (UNSENT.includes(existing.status)) {
        ({ count } = await this.prisma.dqgSubmission.updateMany({
          where: { id: existing.id, status: { in: UNSENT } },
          data: content,
        }));
      } else if (IN_FLIGHT.includes(existing.status)) {
        ({ count } = await this.prisma.dqgSubmission.updateMany({
          where: { id: existing.id, status: { in: IN_FLIGHT } },
          data: { dirty: true },
        }));
      } else if (compensate && existing.status === 'COMPLETED') {
        count = 1; // giữ nguyên bản đã gửi, chỉ tạo phiếu bù
      } else if (existing.payloadHash === payloadHash) {
        ({ count } = existing.dirty
          ? await this.prisma.dqgSubmission.updateMany({
              where: { id: existing.id, status: existing.status },
              data: { dirty: false },
            })
          : { count: 1 });
      } else {
        ({ count } = await this.prisma.dqgSubmission.updateMany({
          where: { id: existing.id, status: existing.status },
          data: {
            ...content,
            attempts: 0,
            nextAttemptAt: null,
            lastError: null,
            transactionId: null,
            messages: Prisma.DbNull,
            dirty: false,
          },
        }));
      }
      if (!count) continue;
      if (compensate) await this.ensureCompensation(existing);
      return;
    }
    this.logger.warn(`Không cập nhật được phiếu ${build.referenceNumber}: trạng thái liên tục đổi`);
  }

  /**
   * Mã tham chiếu đã thuộc chứng từ khác (cùng chi nhánh, cùng loại phiếu) thì không ghi đè: dùng mã + hậu tố theo loại
   * chứng từ gốc (ổn định, cùng chứng từ luôn ra cùng mã). Vẫn trùng → bỏ qua kèm cảnh báo.
   */
  private async withFreeReference(
    branchId: string,
    refType: StockRefType,
    refId: string,
    build: DqgSlotBuild,
  ): Promise<DqgSlotBuild | null> {
    const owns = async (referenceNumber: string) => {
      const found = await this.prisma.dqgSubmission.findUnique({
        where: { branchId_kind_referenceNumber: { branchId, kind: build.kind, referenceNumber } },
        select: { refType: true, refId: true },
      });
      return !found || (found.refType === refType && found.refId === refId);
    };
    if (await owns(build.referenceNumber)) return build;

    const referenceNumber = `${build.referenceNumber}${REF_TYPE_SUFFIX[refType]}`.slice(0, 50);
    if (!(await owns(referenceNumber))) {
      this.logger.warn(`Mã tham chiếu ${build.referenceNumber} (và ${referenceNumber}) đã thuộc chứng từ khác, bỏ qua`);
      return null;
    }
    this.logger.warn(`Mã tham chiếu ${build.referenceNumber} trùng chứng từ khác, dùng ${referenceNumber}`);
    return {
      ...build,
      referenceNumber,
      payload: build.payload ? { ...build.payload, reference_number: referenceNumber } : null,
      warnings: [...build.warnings, `Mã ${build.referenceNumber} trùng chứng từ khác, đổi thành ${referenceNumber}`],
    };
  }

  /** Tạo (nếu chưa có) phiếu bù ngược chiều cho phần đã COMPLETED, số lượng lấy từ payload COMPLETED gần nhất. */
  private async ensureCompensation(sent: DqgSubmission): Promise<void> {
    if (sent.kind === 'STOCK_TAKING' || !sent.completedPayload) return; // kiểm kho không bù được
    const completed = sent.completedPayload as unknown as DqgPayload;
    const reference = `${sent.referenceNumber}-HUY`.slice(0, 50);
    const kind = sent.kind === 'STOCK_IN' ? 'STOCK_OUT' : 'STOCK_IN';
    const items = completed.items
      .filter((item) => item.quantity > 0)
      .map((item) => ({ ...item, system_quantity: undefined, actual_quantity: undefined }));
    if (!items.length) return;
    const payload: DqgPayload = {
      transaction_date: toVietnamDateTime(new Date()),
      reason: 'other',
      reference_number: reference,
      note: `Huỷ chứng từ ${sent.referenceNumber}`.slice(0, 500),
      items,
    };
    try {
      await this.prisma.dqgSubmission.create({
        data: {
          branchId: sent.branchId,
          kind,
          reason: 'other',
          slot: `${sent.slot}_HUY`.slice(0, 20),
          refType: sent.refType,
          refId: sent.refId,
          referenceNumber: reference,
          payload: payload as unknown as Prisma.InputJsonObject,
          payloadHash: hashPayload(payload),
          warnings: [],
        },
      });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error; // đã có phiếu bù: giữ nguyên
    }
  }
}
