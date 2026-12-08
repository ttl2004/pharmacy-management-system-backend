import { Injectable, Logger } from '@nestjs/common';
import { DrugLeafletDraft, Prisma } from '@prisma/client';
import { SYSTEM_ACTOR_ID } from 'src/common/constants/app.constant';
import { PrismaService } from 'src/common/databases/prisma.service';
import { OcrServiceClient } from './ocr-service.client';
import { OcrUsageService } from './ocr-usage.service';
import { DrugLeafletDraftRepository } from './repositories/drug-leaflet-draft.repository';
import { DrugLeafletVersionRepository } from './repositories/drug-leaflet-version.repository';

/** Job trích field từ text đã duyệt: gửi sang OCR và đồng bộ kết quả về bản duyệt. */
@Injectable()
export class LeafletFieldJobService {
  private readonly logger = new Logger(LeafletFieldJobService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly drafts: DrugLeafletDraftRepository,
    private readonly versions: DrugLeafletVersionRepository,
    private readonly ocr: OcrServiceClient,
    private readonly usage: OcrUsageService,
  ) {}

  /**
   * Gửi job cho lần duyệt `versionId`. Lỗi chỉ đánh dấu FAILED để thử lại, bản duyệt vẫn giữ. Bản nháp đã được duyệt
   * lại trong lúc gửi thì bỏ kết quả này. `userId` = người bấm duyệt, dùng để tính chi phí LLM cho đúng người.
   */
  async submit(draftId: string, versionId: string, text: string, userId: string): Promise<void> {
    let extractionId: string | null = null;
    let data: Prisma.DrugLeafletDraftUncheckedUpdateManyInput;
    try {
      extractionId = (await this.ocr.createFieldExtraction(text)).id;
      data = { fieldExtractionId: extractionId };
    } catch (error) {
      this.logger.warn(`Không gửi được job trích field của bản nháp ${draftId}: ${String(error)}`);
      data = { fieldStatus: 'FAILED', fieldError: 'Chưa gửi được sang dịch vụ trích xuất, hãy thử lại' };
    }
    const saved = await this.prisma.$transaction(async (tx) => {
      await this.drafts.lockForSave(tx, draftId);
      if ((await this.versions.findLatestByDraft(draftId, tx))?.id !== versionId) return false;
      const { count } = await tx.drugLeafletDraft.updateMany({
        where: { id: draftId, status: 'APPROVED', fieldStatus: 'PENDING', fieldExtractionId: null },
        data: { ...data, updatedAt: new Date() },
      });
      return count > 0;
    });
    if (saved && extractionId) {
      await this.usage.recordPending({ extractionId, draftId, userId, kind: 'LLM' });
    }
  }

  /** Bản nháp APPROVED đang đợi field: hỏi OCR và ghi kết quả. Lỗi OCR được ném ra. */
  async refresh(draft: DrugLeafletDraft, timeoutMs: number): Promise<DrugLeafletDraft> {
    const { id, status, fieldStatus, fieldExtractionId } = draft;
    if (status !== 'APPROVED' || fieldStatus !== 'PENDING' || !fieldExtractionId) return draft;
    const extraction = await this.ocr.getExtraction(fieldExtractionId, timeoutMs);
    await this.usage.recordLlm(
      id,
      fieldExtractionId,
      extraction,
      draft.updatedBy ?? draft.createdBy ?? SYSTEM_ACTOR_ID,
    );
    if (extraction.status === 'succeeded' && extraction.result) {
      await this.versions.completeFields(id, fieldExtractionId, extraction.result as unknown as Prisma.InputJsonValue);
    } else if (extraction.status === 'failed') {
      await this.prisma.drugLeafletDraft.updateMany({
        where: { id, status: 'APPROVED', fieldStatus: 'PENDING', fieldExtractionId },
        data: { fieldStatus: 'FAILED', fieldError: extraction.error ?? 'Trích field thất bại', updatedAt: new Date() },
      });
    } else {
      return draft;
    }
    return (await this.drafts.findById(id)) ?? draft;
  }
}
