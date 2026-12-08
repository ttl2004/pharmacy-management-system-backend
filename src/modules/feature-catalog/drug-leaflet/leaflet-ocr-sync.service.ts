import { Injectable, Logger } from '@nestjs/common';
import { DrugLeafletDraft, DrugLeafletDraftStatus, LeafletExtractionMethod, Prisma } from '@prisma/client';
import { SYSTEM_ACTOR_ID } from 'src/common/constants/app.constant';
import { LeafletFieldJobService } from './leaflet-field-job.service';
import { LeafletFileStore, toStoredFiles } from './leaflet-file-store';
import { OcrExtraction, OcrServiceClient } from './ocr-service.client';
import { OcrUsageService } from './ocr-usage.service';
import { DrugLeafletDraftRepository } from './repositories/drug-leaflet-draft.repository';

/** Số lần tối đa theo chuỗi `superseded_by` (OCR chạy lại nhiều lần). */
const MAX_SUPERSEDED_HOPS = 3;

/** PostgreSQL không nhận ký tự NUL trong text: ghi lỗi thì bản nháp kẹt PROCESSING mãi. */
export const withoutNul = (text: string | null | undefined) => (text ?? '').replaceAll('\u0000', '');

/** Đồng bộ bản nháp với job trích text bên OCR service. */
@Injectable()
export class LeafletOcrSyncService {
  private readonly logger = new Logger(LeafletOcrSyncService.name);

  constructor(
    private readonly repository: DrugLeafletDraftRepository,
    private readonly ocr: OcrServiceClient,
    private readonly files: LeafletFileStore,
    private readonly fieldJobs: LeafletFieldJobService,
    private readonly usage: OcrUsageService,
  ) {}

  /** Như `refresh` nhưng lỗi OCR giữ nguyên bản nháp cũ. */
  async refreshQuietly(draft: DrugLeafletDraft, timeoutMs: number): Promise<DrugLeafletDraft> {
    try {
      return await this.refresh(draft, timeoutMs);
    } catch (error) {
      this.logger.warn(`Không làm mới được bản nháp ${draft.id}, giữ trạng thái cũ: ${String(error)}`);
      return draft;
    }
  }

  /**
   * PROCESSING: queued|running giữ nguyên, succeeded -> READY (ghi bản raw), failed -> FAILED + error.
   * Theo `superseded_by` nếu OCR đã chạy lại. APPROVED đang đợi field thì đồng bộ job field. Lỗi OCR được ném ra.
   */
  async refresh(draft: DrugLeafletDraft, timeoutMs: number): Promise<DrugLeafletDraft> {
    if (draft.status === 'APPROVED') return this.fieldJobs.refresh(draft, timeoutMs);
    if (draft.status !== 'PROCESSING' || !draft.extractionId) return draft;
    const extraction = await this.follow(draft.extractionId, timeoutMs);
    // Chốt chi phí ngay khi job xong; hàm tự bỏ qua nếu còn queued/running hoặc đã ghi rồi.
    await this.usage.recordOcr(
      draft.id,
      draft.extractionId,
      extraction,
      draft.updatedBy ?? draft.createdBy ?? SYSTEM_ACTOR_ID,
    );
    const status = this.statusOf(extraction);
    const error = status === 'FAILED' ? (extraction.error ?? 'Đọc file thất bại') : null;
    if (status === draft.status && extraction.id === draft.extractionId && error === draft.error) return draft;
    // Chỉ ghi khi bản nháp vẫn PROCESSING: không ghi đè bản vừa được lưu/bỏ ở request khác.
    const updated = await this.repository.updateIfStatus(draft.id, ['PROCESSING'], {
      extractionId: extraction.id,
      status,
      error,
      ...(status === 'READY' && this.textOf(draft, extraction)),
      ...(status === 'READY' && (await this.heicPreviews(draft, extraction.id))),
    });
    return updated ?? (await this.repository.findById(draft.id)) ?? draft;
  }

  /**
   * Trình duyệt không hiện được HEIC: lưu thêm bản WebP của OCR để đối chiếu, file gốc vẫn giữ. Lấy bản WebP lỗi thì
   * bỏ qua, không giữ bản nháp ở PROCESSING.
   */
  private async heicPreviews(draft: DrugLeafletDraft, extractionId: string) {
    const files = toStoredFiles(draft.files);
    if (!files.some((file) => file.contentType === 'image/heic')) return {};
    const next = await Promise.all(
      files.map(async (file, index) => {
        if (file.contentType !== 'image/heic') return file;
        try {
          const { buffer } = await this.ocr.getImage(extractionId, index);
          return { ...file, previewKey: await this.files.savePreview(file, buffer) };
        } catch (error) {
          this.logger.warn(`Không tạo được bản xem của ${file.key}: ${String(error)}`);
          return file;
        }
      }),
    );
    return { files: next };
  }

  /**
   * Bản READY tạo trước khi backend tự giữ file và text: kéo ảnh và text từ OCR về lần đầu được mở.
   */
  async backfillLegacy(draft: DrugLeafletDraft, timeoutMs: number): Promise<DrugLeafletDraft> {
    const hasFiles = toStoredFiles(draft.files).length > 0;
    if (draft.status !== 'READY' || !draft.extractionId || (hasFiles && draft.rawText !== null)) return draft;
    const extraction = await this.follow(draft.extractionId, timeoutMs);
    const data: Prisma.DrugLeafletDraftUncheckedUpdateManyInput = {
      ...(draft.rawText === null && this.textOf(draft, extraction)),
    };
    if (!hasFiles) {
      const images = await Promise.all(
        extraction.images.map(({ index }) => this.ocr.getImage(extraction.id, index)),
      );
      const stored = await this.files.save(
        draft.id,
        images.map(({ buffer }, index) => ({
          buffer,
          filename: `trang-${index + 1}.webp`,
          contentType: 'image/webp',
          extension: 'webp',
        })),
      );
      data.files = stored;
      data.fileKind = 'IMAGES';
    }
    const updated = await this.repository.updateIfStatus(draft.id, ['READY'], data);
    return updated ?? draft;
  }

  private textOf(draft: DrugLeafletDraft, extraction: OcrExtraction) {
    // Bản raw đã có thì không bao giờ ghi lại.
    if (draft.rawText !== null) return {};
    const method =
      (extraction.extraction_method?.toUpperCase() as LeafletExtractionMethod | undefined) ?? 'IMAGE_OCR';
    return {
      machineText: withoutNul(extraction.ocr?.raw),
      rawText: withoutNul(extraction.ocr?.clean),
      method,
      engine: extraction.engine,
      pages: extraction.pages ?? Prisma.DbNull,
    };
  }

  private async follow(extractionId: string, timeoutMs: number): Promise<OcrExtraction> {
    let extraction = await this.ocr.getExtraction(extractionId, timeoutMs);
    for (let hop = 0; extraction.superseded_by && hop < MAX_SUPERSEDED_HOPS; hop++) {
      extraction = await this.ocr.getExtraction(extraction.superseded_by, timeoutMs);
    }
    return extraction;
  }

  private statusOf(extraction: OcrExtraction): DrugLeafletDraftStatus {
    if (extraction.status === 'succeeded') return 'READY';
    if (extraction.status === 'failed') return 'FAILED';
    return 'PROCESSING';
  }
}
