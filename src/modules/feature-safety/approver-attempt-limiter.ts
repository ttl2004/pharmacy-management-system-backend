const MAX_FAILURES = 5;
const WINDOW_MS = 60 * 1000;

/**
 * Chặn dò mật khẩu dược sĩ qua ô duyệt: mỗi nhân viên tối đa 5 lần sai mỗi phút (route cho 20 lần/phút vì tự duyệt
 * từng cặp). Lưu trong bộ nhớ tiến trình. `begin` tính lần thử NGAY để các request song song không lọt; đúng thì `succeed`.
 */
export class ApproverAttemptLimiter {
  private readonly attempts = new Map<string, number[]>();

  /** false = đã quá số lần, không thử nữa. */
  begin(actorId: string, now = Date.now()): boolean {
    const recent = (this.attempts.get(actorId) ?? []).filter((at) => now - at < WINDOW_MS);
    const allowed = recent.length < MAX_FAILURES;
    if (allowed) recent.push(now);
    this.attempts.set(actorId, recent);
    return allowed;
  }

  succeed(actorId: string): void {
    this.attempts.delete(actorId);
  }
}
