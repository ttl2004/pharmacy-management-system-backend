import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { RagServiceClient } from '../rag-service.client';
import type { CorpusExportReason, CorpusExportResult } from './corpus-export.types';
import { RagCorpusExportService } from './rag-corpus-export.service';

export interface CorpusExportState {
  running: boolean;
  pending: boolean;
  pendingReasons: CorpusExportReason[];
  startedAt: string | null;
  lastResult: CorpusExportResult | null;
}

/**
 * Mỗi lúc một lần export. Yêu cầu đến khi đang chạy chỉ bật cờ và gộp lý do; xong thì chạy thêm đúng một lần.
 * Cờ nằm trong bộ nhớ (backend một instance), mất khi khởi động lại thì cron hằng đêm bù.
 */
@Injectable()
export class CorpusExportTrigger {
  private readonly logger = new Logger(CorpusExportTrigger.name);
  private running = false;
  private readonly pendingReasons = new Set<CorpusExportReason>();
  private pendingFull = false;
  private startedAt: string | null = null;
  private lastResult: CorpusExportResult | null = null;

  constructor(
    private readonly exporter: RagCorpusExportService,
    private readonly rag: RagServiceClient,
  ) {}

  /** Trả về ngay; export chạy nền. */
  request(reason: CorpusExportReason, opts: { full?: boolean } = {}): void {
    this.pendingReasons.add(reason);
    this.pendingFull ||= opts.full ?? false;
    if (!this.running) void this.drain();
  }

  getState(): CorpusExportState {
    return {
      running: this.running,
      pending: this.running && this.pendingReasons.size > 0,
      pendingReasons: [...this.pendingReasons],
      startedAt: this.running ? this.startedAt : null,
      lastResult: this.lastResult,
    };
  }

  @Cron('0 0 2 * * *', { timeZone: 'Asia/Ho_Chi_Minh' })
  nightly(): void {
    this.request('nightly');
  }

  private async drain(): Promise<void> {
    this.running = true;
    try {
      while (this.pendingReasons.size > 0) {
        const reasons = [...this.pendingReasons];
        const full = this.pendingFull;
        this.pendingReasons.clear();
        this.pendingFull = false;
        this.startedAt = new Date().toISOString();
        this.lastResult = await this.exporter.run(reasons, full);
        await this.signalRag(this.lastResult);
      }
    } catch (error) {
      this.logger.error(`Vòng export corpus lỗi: ${String(error)}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * Phiên bản mới thì luôn báo. Không đổi thì cron đêm, nút bấm tay và yêu cầu build lại toàn bộ gửi lại phiên bản
   * mới nhất, để RAG lỡ tín hiệu hoặc index lỗi trước đó vẫn bắt kịp.
   */
  private async signalRag(result: CorpusExportResult): Promise<void> {
    const asked = result.full || result.reasons.some((reason) => reason === 'nightly' || reason === 'manual');
    const resend = result.status === 'unchanged' && asked;
    if (!result.version || (result.status !== 'exported' && !resend)) return;
    try {
      await this.rag.requestReindex(result.version, result.full);
    } catch (error) {
      this.logger.warn(`Không báo được RAG index phiên bản ${result.version}: ${String(error)}`);
    }
  }
}
