import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import type { JwtUser } from '../feature-auth/authz/types/authz.types';
import type { RagReindexStatus } from './corpus/rag-reindex.types';
import type { RagChatRequest } from './assistant-chat-context.service';
import type { AssistantFeedbackRequest } from './dtos/assistant.request';

const SHORT_TIMEOUT_MS = 10_000;
/** Thông báo duy nhất ra ngoài khi RAG lỗi: không lộ URL nội bộ hay tên cấu hình; chi tiết chỉ nằm trong log. */
const UNAVAILABLE_MESSAGE = 'Trợ lý đang bận, vui lòng thử lại sau';
/** RAG phải trả header (bắt đầu stream) trong chừng này; tìm tài liệu + gọi LLM lượt đầu thường dưới 10 giây. */
export const CHAT_CONNECT_TIMEOUT_MS = 30_000;
/** Trần cả câu trả lời (L3): stream dài hơn thì controller cắt và báo lỗi, không giữ kết nối mãi khi RAG treo giữa chừng. */
export const CHAT_MAX_DURATION_MS = 180_000;

/**
 * Gọi RAG service (hợp đồng v1: plans/261105-0118-pos-rag-assistant/design.md). BE không đọc nội dung câu trả lời,
 * chỉ chuyển tiếp — đổi baseline sang bản RAG hoàn chỉnh chỉ cần đổi `RAG_SERVICE_URL`.
 */
@Injectable()
export class RagServiceClient {
  private readonly logger = new Logger(RagServiceClient.name);
  private readonly baseUrl: string;
  private readonly internalKey?: string;

  constructor(config: ConfigService) {
    // Bỏ `/` cuối để nối path giữ được tiền tố (vd. http://host/rag).
    this.baseUrl = config.getOrThrow<string>('RAG_SERVICE_URL').replace(/\/+$/, '');
    this.internalKey = config.get<string>('RAG_INTERNAL_KEY') || undefined;
  }

  async getInfo(): Promise<unknown> {
    const response = await this.request('/info', { method: 'GET', signal: AbortSignal.timeout(SHORT_TIMEOUT_MS) });
    return response.json();
  }

  /** Báo RAG index phiên bản corpus vừa export. RAG trả 202 ngay, job chạy nền. */
  async requestReindex(version: string, full: boolean): Promise<void> {
    await this.request('/admin/reindex', {
      method: 'POST',
      body: JSON.stringify({ version, full }),
      signal: AbortSignal.timeout(SHORT_TIMEOUT_MS),
    });
  }

  /** `null` khi RAG tắt, bản cũ chưa có route, hoặc trả lỗi. */
  async getReindexStatus(): Promise<RagReindexStatus | null> {
    try {
      const response = await this.request('/admin/reindex/status', {
        method: 'GET',
        signal: AbortSignal.timeout(SHORT_TIMEOUT_MS),
      });
      return (await response.json()) as RagReindexStatus;
    } catch {
      return null;
    }
  }

  /** Mở stream SSE. Lỗi kết nối/HTTP ném trước khi trả, để controller còn trả JSON lỗi bình thường. */
  async openChat(body: RagChatRequest, user: JwtUser, signal: AbortSignal): Promise<Readable> {
    // Hạn chờ chỉ áp tới lúc nhận header: xong thì gỡ, để không cắt stream đang chảy (trần cả stream do controller giữ).
    const connect = new AbortController();
    const timer = setTimeout(
      () => connect.abort(new DOMException('RAG không phản hồi', 'TimeoutError')),
      CHAT_CONNECT_TIMEOUT_MS,
    );
    let response: Response;
    try {
      response = await this.request(
        '/chat',
        { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.any([signal, connect.signal]) },
        user,
      );
    } finally {
      clearTimeout(timer);
    }
    if (!response.body) {
      this.logger.error(`RAG ${this.baseUrl}/chat trả HTTP ${response.status} nhưng không có nội dung`);
      throw this.unavailable();
    }
    // body của fetch là ReadableStream (web) — đổi sang Readable của Node để `for await` ghi thẳng vào reply.raw.
    return Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>);
  }

  async sendFeedback(body: AssistantFeedbackRequest, user: JwtUser): Promise<void> {
    await this.request(
      '/feedback',
      { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(SHORT_TIMEOUT_MS) },
      user,
    );
  }

  private async request(path: string, init: RequestInit, user?: JwtUser): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.internalKey) headers['X-Internal-Key'] = this.internalKey;
    // Bản RAG hoàn chỉnh gắn vào trace (Langfuse); baseline bỏ qua.
    if (user) {
      headers['X-User-Id'] = user.userId;
      headers['X-Branch-Id'] = user.branchId ?? '';
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    } catch (error) {
      // Người dùng bấm Dừng / đóng kết nối: để controller tự xử lý, không phải lỗi dịch vụ.
      if (
        init.signal?.aborted &&
        !(init.signal.reason instanceof DOMException && init.signal.reason.name === 'TimeoutError')
      ) {
        throw error;
      }
      const timedOut = init.signal?.reason instanceof DOMException && init.signal.reason.name === 'TimeoutError';
      this.logger.error(
        `Không kết nối được RAG ${this.baseUrl}${path}${timedOut ? ' (quá hạn chờ)' : ''}: ${String(error)}`,
      );
      throw this.unavailable();
    }
    if (!response.ok) {
      this.logger.error(
        response.status === 401
          ? `RAG ${this.baseUrl}${path} từ chối khoá nội bộ (401): BE và RAG lệch RAG_INTERNAL_KEY`
          : `RAG ${this.baseUrl}${path} trả HTTP ${response.status}`,
      );
      throw this.unavailable();
    }
    return response;
  }

  private unavailable(): ErrorException {
    return new ErrorException({ code: ErrorCode.ASSISTANT_UNAVAILABLE, message: UNAVAILABLE_MESSAGE });
  }
}
