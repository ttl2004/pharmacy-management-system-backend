import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { DqgCryptoService } from './dqg-crypto.service';
import { DqgRuntimeSettingsService } from './dqg-runtime-settings.service';

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 5;
const BACKOFF_BASE_MS = 500;
const BACKOFF_MAX_MS = 30_000;
const RETRY_AFTER_MAX_MS = 60_000;
/** Đăng nhập lại trước hạn token 60 s. */
const TOKEN_MARGIN_MS = 60_000;

const loginSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().positive().default(3600),
});

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface CsdlDuocRequestOptions {
  method?: 'GET' | 'POST';
  query?: Record<string, string | number | undefined>;
  /** Body JSON (POST giao dịch). */
  json?: unknown;
  /** Tài khoản đăng nhập để gọi API (token cache theo tài khoản). */
  accountId: string;
  /** Số lần retry tối đa cho lỗi mạng/429/5xx (mặc định 5). */
  retries?: number;
}

/**
 * Lỗi gọi CSDL Dược. `status` = mã HTTP (null khi lỗi mạng/timeout/JSON hỏng), `body` = nội dung phản hồi nếu đọc được
 * (lỗi 400 trả chi tiết sai ở đây).
 */
export class CsdlDuocHttpError extends ErrorException {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly body: unknown = undefined,
  ) {
    super({ code: ErrorCode.DRUG_SOURCE_UNAVAILABLE, message });
  }

  /**
   * Lỗi tạm thời phía kết nối / nguồn: mất mạng, timeout, dữ liệu trả về hỏng, 429, 5xx. Sau khi hết lượt thử lại thì
   * "mất kết nối", khác với lỗi tài khoản (401/4xx) hay lỗi dữ liệu gửi đi.
   */
  get isTransient(): boolean {
    return this.status === null || this.status === 429 || this.status >= 500;
  }

  /** Lỗi do dữ liệu gửi đi (4xx trừ 401/429): gửi lại y nguyên không thể khá hơn. */
  get isClientError(): boolean {
    return (
      this.status !== null && this.status >= 400 && this.status < 500 && this.status !== 401 && this.status !== 429
    );
  }

  /** Tài khoản không đăng nhập được / token bị từ chối sau khi đăng nhập lại. */
  get isAuthFailure(): boolean {
    return this.status === 401;
  }
}

/** CSDL Dược từ chối tài khoản/mật khẩu khi đăng nhập (khác lỗi mạng/5xx tạm thời). */
export class CsdlDuocLoginError extends CsdlDuocHttpError {
  override get isAuthFailure(): boolean {
    return true;
  }
}

interface CachedToken {
  value: string;
  expiresAt: number;
}

/**
 * HTTP dùng chung cho API CSDL Dược (sandbox/thật): đăng nhập theo tài khoản (token cache theo `accountId`), một bộ
 * giới hạn tốc độ cho mọi lời gọi, retry.
 */
@Injectable()
export class CsdlDuocHttpClient {
  private readonly tokens = new Map<string, CachedToken>();
  private readonly logins = new Map<string, Promise<string>>();
  /** Đếm số lần huỷ token theo tài khoản: lần đăng nhập đã bắt đầu trước khi huỷ không được ghi lại token cũ. */
  private readonly epochs = new Map<string, number>();
  /** Thời điểm sớm nhất request kế tiếp được gửi (rate limiter dùng chung). */
  private nextSlot = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: DqgCryptoService,
    private readonly settings: DqgRuntimeSettingsService,
  ) {}

  /** Bỏ token đã cache (sau khi đổi mật khẩu hoặc đánh dấu lỗi đăng nhập). */
  invalidateToken(accountId: string): void {
    this.tokens.delete(accountId);
    this.logins.delete(accountId);
    this.epochs.set(accountId, (this.epochs.get(accountId) ?? 0) + 1);
  }

  /** Đăng nhập thử bằng tài khoản/mật khẩu chưa lưu; không cache token. Sai tài khoản ném `CsdlDuocLoginError`. */
  async testLogin(username: string, password: string): Promise<void> {
    await this.login(username, password);
  }

  /**
   * Kiểm tra nhanh trước khi bắt đầu việc dài: đăng nhập bằng tài khoản ĐÃ LƯU, một lần duy nhất (không thử lại, chờ tối đa
   * một lần timeout), không cache token. Mất kết nối → `CsdlDuocHttpError`; bị từ chối → `CsdlDuocLoginError`.
   */
  async checkStoredAccount(accountId: string): Promise<void> {
    const account = await this.prisma.dqgAccount.findUnique({
      where: { id: accountId },
      select: { username: true, passwordEnc: true },
    });
    if (!account) throw new CsdlDuocLoginError('Tài khoản CSDL Dược không tồn tại');
    await this.login(account.username, this.crypto.decrypt(account.passwordEnc), 0);
  }

  /**
   * Gửi request kèm token của tài khoản: giới hạn tốc độ, timeout, retry cho lỗi mạng/429/5xx (backoff lũy thừa +
   * jitter, tôn trọng Retry-After), gặp 401 thì đăng nhập lại đúng 1 lần.
   */
  async request(path: string, options: CsdlDuocRequestOptions): Promise<unknown> {
    const { method = 'GET', query, json, accountId, retries = MAX_RETRIES } = options;
    const url = await this.buildUrl(path, query);

    for (let reauthed = false; ;) {
      const epoch = this.epochs.get(accountId) ?? 0;
      let token = await this.getToken(accountId);
      // Token bị huỷ trong lúc chờ đăng nhập (đổi tài khoản/mật khẩu): token vừa nhận là bản cũ, lấy lại đúng một lần.
      if ((this.epochs.get(accountId) ?? 0) !== epoch) token = await this.getToken(accountId);
      // KHÔNG gửi `Accept: application/json`: sandbox CSDL Dược khi có header này trả 500 chung chung thay cho 400
      // kèm lý do, làm lỗi dữ liệu bị coi là lỗi tạm thời và gửi lại mãi.
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (json !== undefined) headers['Content-Type'] = 'application/json';
      try {
        return await this.fetchJson(
          url,
          { method, headers, body: json !== undefined ? JSON.stringify(json) : undefined },
          retries,
        );
      } catch (error) {
        if (!(error instanceof CsdlDuocHttpError) || error.status !== 401 || reauthed) throw error;
        reauthed = true;
        if (this.tokens.get(accountId)?.value === token) this.tokens.delete(accountId);
      }
    }
  }

  /** Token còn hạn của tài khoản; nhiều request cùng lúc dùng chung một lần đăng nhập. */
  private getToken(accountId: string): Promise<string> {
    const cached = this.tokens.get(accountId);
    if (cached && Date.now() < cached.expiresAt - TOKEN_MARGIN_MS) return Promise.resolve(cached.value);
    let pending = this.logins.get(accountId);
    if (!pending) {
      const login: Promise<string> = this.loginAccount(accountId).finally(() => {
        // Chỉ gỡ chính lần đăng nhập này (có thể đã bị huỷ/thay bằng lần mới).
        if (this.logins.get(accountId) === login) this.logins.delete(accountId);
      });
      pending = login;
      this.logins.set(accountId, pending);
    }
    return pending;
  }

  private async loginAccount(accountId: string): Promise<string> {
    const epoch = this.epochs.get(accountId) ?? 0;
    const account = await this.prisma.dqgAccount.findUnique({
      where: { id: accountId },
      select: { username: true, passwordEnc: true },
    });
    if (!account) throw new CsdlDuocLoginError('Tài khoản CSDL Dược không tồn tại');
    const token = await this.login(account.username, this.crypto.decrypt(account.passwordEnc));
    // Token bị huỷ trong lúc đăng nhập (đổi tài khoản/mật khẩu): bỏ kết quả cũ, không cache.
    if ((this.epochs.get(accountId) ?? 0) === epoch) this.tokens.set(accountId, token);
    return token.value;
  }

  /** `POST /auth/login` (form-urlencoded, mật khẩu Base64). 4xx = tài khoản bị từ chối; lỗi khác là tạm thời. */
  private async login(username: string, password: string, retries = MAX_RETRIES): Promise<CachedToken> {
    let body: unknown;
    try {
      body = await this.fetchJson(
        await this.buildUrl('auth/login'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            username,
            password: Buffer.from(password, 'utf8').toString('base64'),
          }).toString(),
        },
        retries,
      );
    } catch (error) {
      if (error instanceof CsdlDuocHttpError && error.status !== null && error.status >= 400 && error.status < 500) {
        throw new CsdlDuocLoginError('CSDL Dược từ chối đăng nhập', error.status, error.body);
      }
      throw error;
    }
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) throw new CsdlDuocHttpError('Đăng nhập CSDL Dược không trả access_token');
    return { value: parsed.data.access_token, expiresAt: Date.now() + parsed.data.expires_in * 1000 };
  }

  /** Một lời gọi có giới hạn tốc độ + timeout; retry lỗi mạng/429/5xx, các lỗi HTTP khác ném kèm `status` + `body`. */
  private async fetchJson(url: URL, init: RequestInit, retries: number): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        await this.throttle();
        response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      } catch {
        if (attempt >= retries) throw new CsdlDuocHttpError(`Không gọi được CSDL Dược (${url.origin})`);
        await sleep(this.backoff(attempt));
        continue;
      }
      if ((response.status === 429 || response.status >= 500) && attempt < retries) {
        const wait = this.retryAfterMs(response) ?? this.backoff(attempt);
        await response.body?.cancel();
        await sleep(wait);
        continue;
      }
      if (!response.ok) {
        throw new CsdlDuocHttpError(
          `CSDL Dược trả lỗi HTTP ${response.status}`,
          response.status,
          await this.readBody(response),
        );
      }
      try {
        return await response.json();
      } catch {
        throw new CsdlDuocHttpError('CSDL Dược trả dữ liệu không phải JSON');
      }
    }
  }

  /** Ghép sau `/v2` (không dùng `new URL('/path', base)` vì làm mất `/v2`). */
  private async buildUrl(path: string, query?: Record<string, string | number | undefined>): Promise<URL> {
    const { sourceUrl } = await this.settings.get();
    const url = new URL(`${sourceUrl}/${path.replace(/^\/+/, '')}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url;
  }

  /** Chia slot gửi request đều theo `dqg.sync_rps` (đọc lại mỗi lần, đổi cấu hình có hiệu lực ngay), dùng chung cho mọi lời gọi của client. */
  private async throttle(): Promise<void> {
    const { syncRps } = await this.settings.get();
    const now = Date.now();
    const at = Math.max(now, this.nextSlot);
    this.nextSlot = at + 1000 / syncRps;
    if (at > now) await sleep(at - now);
  }

  private backoff(attempt: number): number {
    const exp = Math.min(BACKOFF_BASE_MS * 2 ** attempt, BACKOFF_MAX_MS);
    return exp / 2 + Math.random() * (exp / 2);
  }

  /** `Retry-After` dạng giây hoặc ngày giờ HTTP; trần 60 s. */
  private retryAfterMs(response: Response): number | null {
    const header = response.headers.get('retry-after');
    if (!header) return null;
    const seconds = Number(header);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), RETRY_AFTER_MAX_MS) : null;
  }

  /** Nội dung lỗi: JSON nếu parse được, không thì chuỗi thô (rỗng = undefined). */
  private async readBody(response: Response): Promise<unknown> {
    const text = await response.text().catch(() => '');
    if (!text) return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
}
