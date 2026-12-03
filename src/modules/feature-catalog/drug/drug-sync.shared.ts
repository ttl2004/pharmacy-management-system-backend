import type { Prisma, PrismaClient } from '@prisma/client';

/** Run bị huỷ hoặc tạm dừng (status đổi từ ngoài): worker dừng, không coi là lỗi. Trạng thái thật đọc lại ở worker. */
export class RunInterruptedError extends Error {
  constructor() {
    super('Lần đồng bộ đã bị huỷ hoặc tạm dừng');
  }
}

/** Heartbeat cũ hơn ngưỡng này (phút) thì coi worker đã chết/treo (dùng ở `claim()` và khi dừng run). */
export const STALE_HEARTBEAT_MINUTES = 5;

/** Số dòng cảnh báo tối đa giữ trong cột `drug_sync_runs.warnings` (tương thích màn cũ); đầy đủ ở `drug_sync_run_warnings`. */
export const MAX_WARNINGS = 200;

/** Số dòng mỗi lần `createMany` khi ghi cảnh báo (mỗi dòng 2 tham số, còn xa trần tham số của Postgres). */
const WARNING_FLUSH_CHUNK = 2000;

const DROPPED_MARKER = '… và ';

/** Ghi `messages` vào bảng theo chunk và tăng `warningCount` — tất cả trên `client` (nên là một transaction). */
async function insertWarnings(client: Prisma.TransactionClient, runId: string, messages: readonly string[]) {
  for (let i = 0; i < messages.length; i += WARNING_FLUSH_CHUNK) {
    await client.drugSyncRunWarning.createMany({
      data: messages.slice(i, i + WARNING_FLUSH_CHUNK).map((message) => ({ runId, message })),
    });
  }
  await client.drugSyncRun.updateMany({ where: { id: runId }, data: { warningCount: { increment: messages.length } } });
}

/**
 * Gom cảnh báo của một run. Có hai đường ghi vào `drug_sync_run_warnings`:
 * - Cảnh báo của lô/trang: ghi TRONG transaction của lô (`writeInTx`), rồi `commit` vào bộ nhớ sau khi transaction
 *   thành công — lô bị rollback thì không để lại cảnh báo nào, lô chạy lại không bị trùng.
 * - Cảnh báo ngoài transaction (`add`): chờ trong `pending`, `flush` ghi nguyên tử một transaction riêng.
 * Cột Json cũ chỉ giữ `MAX_WARNINGS` dòng đầu cho màn cũ.
 */
export class WarningSink {
  private readonly lines: string[];
  private total: number;
  private pending: string[] = [];

  /** `initial` là cảnh báo đã lưu từ phiên trước (không ghi lại vào bảng); `knownTotal` là tổng đã đếm của run. */
  constructor(initial: readonly string[] = [], knownTotal = 0) {
    this.lines = initial.filter((l) => !l.startsWith(DROPPED_MARKER)).slice(0, MAX_WARNINGS);
    this.total = Math.max(this.lines.length, knownTotal);
  }

  private remember(messages: readonly string[]): void {
    this.total += messages.length;
    for (const message of messages) {
      if (this.lines.length >= MAX_WARNINGS) break;
      this.lines.push(message);
    }
  }

  /** Cảnh báo ngoài transaction: chờ `flush`. */
  add(message: string): void {
    this.pending.push(message);
    this.remember([message]);
  }

  /** Ghi cảnh báo của lô vào bảng trong transaction `tx` của lô (chưa tính vào bộ nhớ; gọi `commit` sau khi commit). */
  async writeInTx(tx: Prisma.TransactionClient, runId: string, messages: readonly string[]): Promise<void> {
    if (messages.length) await insertWarnings(tx, runId, messages);
  }

  /** Transaction của lô đã commit: đưa cảnh báo của lô vào bộ nhớ (cột Json + tổng). */
  commit(messages: readonly string[]): void {
    this.remember(messages);
  }

  /** Nội dung cột `warnings` (Json): tối đa `MAX_WARNINGS` dòng đầu + một dòng đếm phần còn lại. */
  toArray(): string[] {
    const dropped = this.total - this.lines.length;
    return dropped > 0 ? [...this.lines, `${DROPPED_MARKER}${dropped} cảnh báo khác`] : [...this.lines];
  }

  /** Ghi các cảnh báo `add` chưa lưu trong MỘT transaction (lỗi thì không ghi gì, giữ lại để lần sau ghi tiếp). */
  async flush(db: Pick<PrismaClient, '$transaction'>, runId: string): Promise<void> {
    if (!this.pending.length) return;
    const batch = this.pending.splice(0);
    try {
      await db.$transaction((tx) => insertWarnings(tx, runId, batch), { timeout: 60_000 });
    } catch (error) {
      this.pending.unshift(...batch);
      throw error;
    }
  }
}
