/** Run bị huỷ hoặc tạm dừng (status đổi từ ngoài): worker dừng, không coi là lỗi. Trạng thái thật đọc lại ở worker. */
export class RunInterruptedError extends Error {
  constructor() {
    super('Lần đồng bộ đã bị huỷ hoặc tạm dừng');
  }
}

/** Heartbeat cũ hơn ngưỡng này (phút) thì coi worker đã chết/treo (dùng ở `claim()` và khi dừng run). */
export const STALE_HEARTBEAT_MINUTES = 5;

/** Số dòng cảnh báo tối đa lưu trong `drug_sync_runs.warnings`. */
export const MAX_WARNINGS = 200;

/** Gom cảnh báo của một run, quá `MAX_WARNINGS` thì chỉ đếm phần dư. */
export class WarningSink {
  private readonly lines: string[];
  private dropped = 0;

  constructor(initial: readonly string[] = []) {
    this.lines = [...initial].slice(0, MAX_WARNINGS);
  }

  add(message: string): void {
    if (this.lines.length < MAX_WARNINGS) this.lines.push(message);
    else this.dropped++;
  }

  toArray(): string[] {
    return this.dropped ? [...this.lines, `… và ${this.dropped} cảnh báo khác`] : [...this.lines];
  }
}
