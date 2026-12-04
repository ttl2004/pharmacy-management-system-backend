import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DrugLeafletDraft } from '@prisma/client';
import { OcrInvalidStateError, OcrServiceClient } from './ocr-service.client';
import type { OcrFieldKey } from './ocr-field-mapping';
import { DrugLeafletDraftRepository } from './repositories/drug-leaflet-draft.repository';

/** Tối đa 10 lượt thử cho việc sau lưu (design §8). */
const MAX_FOLLOW_UP_ATTEMPTS = 10;
const CRON_BATCH_SIZE = 50;
/** Số lần tối đa theo chuỗi `superseded_by` khi gửi feedback. */
const MAX_SUPERSEDED_HOPS = 3;

type FeedbackPayload = { rating: number; final_fields: Record<OcrFieldKey, string> };

/**
 * Việc sau khi lưu bản nháp, chạy ngoài transaction lưu: gửi feedback theo field sang OCR. Lỗi tăng `followUpAttempts`,
 * ghi `followUpError`; cron thử lại.
 */
@Injectable()
export class DrugLeafletFollowUpService {
  private readonly logger = new Logger(DrugLeafletFollowUpService.name);
  /** Cờ trong process: lượt cron đang chạy. */
  private running = false;

  constructor(
    private readonly drafts: DrugLeafletDraftRepository,
    private readonly ocr: OcrServiceClient,
  ) {}

  /** Mỗi 15 phút làm lại việc còn thiếu cho bản nháp SAVED, tối đa 10 lượt mỗi bản. */
  @Cron('0 */15 * * * *')
  async retryPending(): Promise<void> {
    // Lượt trước chưa xong (OCR chậm) thì bỏ lượt này, tránh hai lượt cùng xử lý một bản nháp trong một process.
    if (this.running) return;
    this.running = true;
    try {
      const pending = await this.drafts.findFollowUpPending(MAX_FOLLOW_UP_ATTEMPTS, CRON_BATCH_SIZE);
      for (const draft of pending) {
        // Lỗi một bản nháp (vd. ghi DB) không dừng cả lô.
        try {
          await this.processDraft(draft);
        } catch (error) {
          this.logger.error(`Việc sau lưu bản nháp ${draft.id} lỗi`, error as Error);
        }
      }
      if (pending.length) this.logger.log(`Đã chạy lại việc sau lưu cho ${pending.length} bản nháp`);
    } catch (error) {
      this.logger.error('Job việc sau lưu bản nháp lỗi', error as Error);
    } finally {
      this.running = false;
    }
  }

  async run(draftId: string): Promise<void> {
    const draft = await this.drafts.findById(draftId);
    if (draft) await this.processDraft(draft);
  }

  private async processDraft(draft: DrugLeafletDraft): Promise<void> {
    if (draft.status !== 'SAVED' || draft.feedbackSentAt) return;
    try {
      await this.sendFeedback(draft);
    } catch (error) {
      const followUpError = `Feedback: ${error instanceof Error ? error.message : String(error)}`;
      this.logger.warn(`Việc sau lưu bản nháp ${draft.id} lỗi: ${followUpError}`);
      await this.drafts.recordFollowUp(draft.id, { followUpError }, true);
      return;
    }
    await this.drafts.recordFollowUp(draft.id, { feedbackSentAt: new Date(), followUpError: null }, false);
  }

  /**
   * Gửi feedback cho job đã trích field (bản nháp cũ: job đọc ảnh). OCR trả 409: nếu bản đã bị chạy lại thay thế
   * (`superseded_by`) thì gửi cho bản mới nhất; nếu bản chưa succeeded thì báo lỗi (tính một lượt thử).
   */
  private async sendFeedback(draft: DrugLeafletDraft): Promise<void> {
    const payload = draft.feedbackPayload as unknown as FeedbackPayload | null;
    const extractionId = draft.fieldExtractionId ?? draft.extractionId;
    if (!payload || !extractionId) throw new Error('Bản nháp thiếu feedbackPayload hoặc extractionId');
    try {
      await this.ocr.sendFeedback(extractionId, payload);
      return;
    } catch (error) {
      if (!(error instanceof OcrInvalidStateError)) throw error;
    }

    let extraction = await this.ocr.getExtraction(extractionId);
    for (let hop = 0; extraction.superseded_by && hop < MAX_SUPERSEDED_HOPS; hop++) {
      extraction = await this.ocr.getExtraction(extraction.superseded_by);
    }
    if (extraction.id === extractionId || extraction.status !== 'succeeded') {
      throw new Error(`Extraction ${extraction.id} chưa thể nhận feedback (trạng thái ${extraction.status})`);
    }
    await this.ocr.sendFeedback(extraction.id, payload);
  }
}
