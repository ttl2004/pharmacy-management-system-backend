import { Injectable, Logger } from '@nestjs/common';
import { DqgSubmissionStatus, Prisma, StockRefType } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { DqgBranch, DqgPayloadBuilder, DqgSlotBuild, hashPayload } from './dqg-payload.builder';

const SCAN_PAGE = 2000;
/**
 * Chỉ đọc movement đã "nguội" 30 s. `createdAt` của movement là giờ BẮT ĐẦU transaction kho (có thể kéo dài tới 20 s),
 * nên ngoài độ trễ này mỗi lượt quét còn đọc chồng lấn lại từ `con trỏ − 2 phút` (producer idempotent theo payloadHash).
 */
const SETTLE_MS = 30_000;
const OVERLAP_MS = 2 * 60_000;
const CURSOR_ID = 1;
/** Con trỏ quét phiếu kiểm kho theo `updatedAt` (phiếu khớp hết không sinh movement nên sổ kho không thấy). */
const TAKE_CURSOR_ID = 2;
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

interface TakeScanRow {
  id: string;
  updatedAt: Date | null;
  branchId: string;
  confirmedAt: Date | null;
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
        for (const id of [CURSOR_ID, TAKE_CURSOR_ID]) {
          const cursor = await tx.dqgCursor.upsert({ where: { id }, create: { id }, update: {} });
          if (cursor.lastCreatedAt && cursor.lastCreatedAt > mark) {
            await tx.dqgCursor.update({ where: { id }, data: { lastCreatedAt: mark, lastId: null } });
          }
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
    await this.scanStockTakes(tx, branches, earliest, upper, result);
    if (result.groups) this.logger.log(`Quét sổ kho: ${result.movements} movement, ${result.groups} chứng từ`);
    return result;
  }

  /**
   * Nguồn quét thứ hai: phiếu kiểm kho đã xác nhận theo `updatedAt` (con trỏ riêng id=2, cùng SETTLE_MS/OVERLAP_MS;
   * giá trị `updatedAt` lưu trong cột `lastCreatedAt` của `dqg_cursor`). Phiếu mọi dòng khớp không có movement nào nên
   * chỉ phát hiện được từ đây; phiếu có movement thì dựng lại giống nhau. Phiếu kiểm đã xác nhận không sửa/huỷ được.
   * Giới hạn đã biết: phiếu kiểm chờ kết quả/bị chặn thứ tự trong sender như phiếu khác, không có cơ chế riêng.
   */
  private async scanStockTakes(
    tx: Prisma.TransactionClient,
    branches: Map<string, DqgBranch>,
    earliest: number,
    upper: Date,
    result: DqgScanResult,
  ): Promise<void> {
    const cursor = await tx.dqgCursor.upsert({
      where: { id: TAKE_CURSOR_ID },
      create: { id: TAKE_CURSOR_ID },
      update: {},
    });
    let stored = cursor.lastCreatedAt ? { at: cursor.lastCreatedAt, id: cursor.lastId } : null;
    const from = new Date(Math.max(earliest, stored ? stored.at.getTime() - OVERLAP_MS : earliest));
    let page: { at: Date; id: string } | null = null;

    for (;;) {
      const rows: TakeScanRow[] = await this.prisma.stockAdjustment.findMany({
        where: {
          branchId: { in: [...branches.keys()] },
          type: 'STOCK_TAKE',
          status: 'CONFIRMED',
          confirmedAt: { not: null },
          updatedAt: { gte: from, lt: upper },
          ...(page ? { OR: [{ updatedAt: { gt: page.at } }, { updatedAt: page.at, id: { gt: page.id } }] } : {}),
        },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: SCAN_PAGE,
        select: { id: true, updatedAt: true, branchId: true, confirmedAt: true },
      });
      if (!rows.length) break;

      for (const row of rows) {
        const branch = branches.get(row.branchId)!;
        // Mốc kết nối do builder xét (movement createdAt, hoặc confirmedAt nếu phiếu không có movement).
        await this.refreshGroup(branch, 'STOCK_ADJUSTMENT', row.id);
        result.groups++;
      }

      const tail = rows[rows.length - 1];
      const at = tail.updatedAt!;
      page = { at, id: tail.id };
      const ahead =
        !stored || at > stored.at || (at.getTime() === stored.at.getTime() && (!stored.id || tail.id > stored.id));
      if (ahead) {
        stored = { at, id: tail.id };
        await tx.dqgCursor.update({ where: { id: TAKE_CURSOR_ID }, data: { lastCreatedAt: at, lastId: tail.id } });
      }
      if (rows.length < SCAN_PAGE) break;
    }
  }

  /** Dựng lại các phiếu của một chứng từ gốc rồi đồng bộ vào hàng đợi. Idempotent (so sánh `payloadHash`). */
  async refreshGroup(branch: DqgBranch, refType: StockRefType, refId: string): Promise<void> {
    const builds = await this.builder.buildGroup(branch, refType, refId);
    for (const build of builds) await this.upsert(branch.id, refType, refId, build);
  }

  /**
   * Lý do từng dòng không gửi của phiếu ngoài phạm vi (SKIPPED) mà bản ghi cũ không lưu `warnings`: dựng lại bằng chính
   * builder, chỉ đọc (không ghi, không gửi). Không dựng lại được thì trả mảng rỗng.
   */
  async explainSkipped(row: {
    branchId: string;
    slot: string;
    kind: string;
    refType: StockRefType | null;
    refId: string | null;
  }): Promise<string[]> {
    if (!row.refType || !row.refId) return [];
    const branch = await this.findLinkedBranch(row.branchId);
    if (!branch) return [];
    const builds = await this.builder.buildGroup(branch, row.refType, row.refId);
    const match = builds.find((b) => b.slot === row.slot && b.kind === row.kind && !b.payload);
    return match?.warnings ?? [];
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
   * chứng từ khác thì thêm hậu tố theo loại chứng từ.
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

      // Phiếu kiểm kho đã xác nhận không sửa/huỷ được nên hash chỉ đổi khi builder đổi: phiếu đã COMPLETED thì không
      // gửi lại (tránh gửi trùng). Đang gửi → dirty; bị từ chối/lỗi → dựng lại và gửi lại như phiếu khác.
      if (build.kind === 'STOCK_TAKING' && existing.status === 'COMPLETED' && existing.payloadHash !== payloadHash) {
        this.logger.warn(`Phiếu kiểm ${existing.referenceNumber} đã hoàn tất nhưng payload dựng lại khác, giữ nguyên`);
        return;
      }
      // Chứng từ đã gửi bị cấm sửa/huỷ (DqgDocumentGuard); gặp dữ liệu cũ ròng 0 thì chỉ cảnh báo, không tạo phiếu bù.
      if (!build.payload && !UNSENT.includes(existing.status) && !IN_FLIGHT.includes(existing.status)) {
        this.logger.warn(
          `Phiếu ${existing.referenceNumber} đã gửi (${existing.status}) nhưng chứng từ nay không còn dòng hợp lệ, giữ nguyên`,
        );
        return;
      }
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
}
