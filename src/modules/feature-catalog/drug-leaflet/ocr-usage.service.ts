import { Injectable, Logger } from '@nestjs/common';
import { OcrUsageKind, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { OcrSettingsService } from '../../feature-system-setting/ocr-settings.service';
import { vietnamMonthKey } from '../../feature-system-setting/vision-quota';
import type { OcrExtraction } from './ocr-service.client';

type UsageKind = 'OCR' | 'LLM';

interface PendingUsage {
  extractionId: string;
  draftId: string;
  userId: string;
  kind: UsageKind;
}

interface VisionQuotaRow {
  usedImages: number;
  freeLimit: number;
}

const DONE = new Set(['succeeded', 'failed']);

/**
 * Số request Vision của một extraction. PDF không lưu ảnh vào `images` — mỗi trang scan là một phần tử
 * `pages` với method `ocr`; ảnh tải lên thì đếm `images`.
 */
export function visionRequestCount(extraction: Pick<OcrExtraction, 'pages' | 'images'>): number {
  if (extraction.pages?.length) return extraction.pages.filter((page) => page.method === 'ocr').length;
  return extraction.images?.length ?? 0;
}

/**
 * Ghi chi phí từng lượt OCR/LLM vào `ocr_usages`. BE gọi lúc gửi job (PENDING) và lúc job xong (RECORDED);
 * mọi thao tác đều idempotent vì danh sách/chi tiết bản nháp hỏi lại OCR nhiều lần.
 */
@Injectable()
export class OcrUsageService {
  private readonly logger = new Logger(OcrUsageService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: OcrSettingsService,
  ) {}

  /** Ghi trước một dòng PENDING để biết ai khởi chạy, kể cả khi job xong ở request của người khác. */
  async recordPending({ extractionId, draftId, userId, kind }: PendingUsage): Promise<void> {
    try {
      await this.prisma.ocrUsage.upsert({
        where: { extractionId_kind: { extractionId, kind } },
        create: { extractionId, draftId, userId, kind: kind as OcrUsageKind, status: 'PENDING' },
        // Không đổi người khởi chạy nếu dòng đã có.
        update: {},
      });
    } catch (error) {
      this.logger.warn(`Không ghi được lượt ${kind} đang chờ (${extractionId}): ${String(error)}`);
    }
  }

  /**
   * Chốt số liệu lượt OCR. `requestedExtractionId` là id bản nháp đang giữ; id thật có thể là bản thay thế sau khi
   * OCR chạy lại. Chỉ trừ quỹ Vision khi engine là `vision` và có ảnh.
   */
  async recordOcr(
    draftId: string,
    requestedExtractionId: string | null,
    extraction: OcrExtraction,
    fallbackUserId: string,
  ): Promise<void> {
    if (!DONE.has(extraction.status)) return;
    try {
      const row = await this.rowFor(requestedExtractionId, extraction.id, 'OCR', draftId, fallbackUserId);
      if (row.status !== 'RECORDED') {
        const engine = extraction.engine;
        const images = visionRequestCount(extraction);
        if (engine === 'vision' && images > 0) {
          await this.recordVision(row.id, extraction.id, engine, images);
        } else {
          await this.prisma.ocrUsage.update({
            where: { id: row.id },
            data: {
              extractionId: extraction.id,
              status: 'RECORDED',
              engine,
              model: null,
              images,
              freeImages: 0,
              paidImages: 0,
              costUsd: new Prisma.Decimal(0),
              unitPriceUsd: null,
              quotaMonth: null,
              recordedAt: new Date(),
            },
          });
        }
      }

      // Job chạy lại kiểu "full" vừa OCR vừa gọi LLM: ghi thêm phần LLM nếu OCR có trả usage.
      // Vẫn chạy khi dòng OCR đã RECORDED, để lần đồng bộ sau bù được phần LLM nếu lần trước lỗi giữa chừng.
      await this.recordLlmFromExtraction(draftId, extraction.id, extraction, fallbackUserId);
    } catch (error) {
      this.logger.warn(`Không ghi được chi phí OCR ${extraction.id}: ${String(error)}`);
    }
  }

  /** Chốt số liệu lời gọi LLM trích xuất trường (job `/extractions/fields`). */
  async recordLlm(
    draftId: string,
    requestedExtractionId: string | null,
    extraction: OcrExtraction,
    fallbackUserId: string,
  ): Promise<void> {
    if (!DONE.has(extraction.status)) return;
    try {
      // Job trích field: kể cả lỗi trước khi có usage vẫn ghi một dòng để thống kê biết có lời gọi không rõ giá.
      await this.recordLlmFromExtraction(draftId, extraction.id, extraction, fallbackUserId, false);
    } catch (error) {
      this.logger.warn(`Không ghi được chi phí LLM ${extraction.id}: ${String(error)}`);
    }
  }

  private async recordLlmFromExtraction(
    draftId: string,
    extractionId: string,
    extraction: OcrExtraction,
    fallbackUserId: string,
    requireEvidence = true,
  ): Promise<void> {
    const usage = extraction.llm_usage;
    if (requireEvidence && !usage && !extraction.llm_model) return;
    const row = await this.rowFor(extractionId, extractionId, 'LLM', draftId, fallbackUserId);
    if (row.status === 'RECORDED') return;

    const cost = usage?.cost_usd;
    const costUsd =
      typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? new Prisma.Decimal(cost) : null;
    await this.prisma.ocrUsage.update({
      where: { id: row.id },
      data: {
        extractionId,
        status: 'RECORDED',
        engine: null,
        model: usage?.model ?? extraction.llm_model ?? null,
        images: 0,
        freeImages: 0,
        paidImages: 0,
        inputTokens: usage?.prompt_tokens ?? 0,
        outputTokens: usage?.completion_tokens ?? 0,
        costUsd,
        unitPriceUsd: null,
        quotaMonth: null,
        recordedAt: new Date(),
      },
    });
  }

  /** Trừ quỹ và chốt chi phí Vision trong một transaction có khoá dòng, hai request song song không cùng hưởng free. */
  private async recordVision(usageId: string, extractionId: string, engine: string, images: number): Promise<void> {
    const { pricePer1000Usd, freeImagesPerMonth } = await this.settings.getVisionPricing();
    const month = vietnamMonthKey();
    await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT "status"::text AS "status" FROM "ocr_usages" WHERE "id" = ${usageId}::uuid FOR UPDATE`;
      if (locked?.status === 'RECORDED') return;

      await tx.$executeRaw`
        INSERT INTO "vision_quota_months" ("month", "freeLimit", "usedImages", "updatedAt")
        VALUES (${month}, ${freeImagesPerMonth}, 0, now())
        ON CONFLICT ("month") DO NOTHING`;
      const [quota] = await tx.$queryRaw<VisionQuotaRow[]>`
        SELECT "usedImages", "freeLimit" FROM "vision_quota_months" WHERE "month" = ${month} FOR UPDATE`;

      const free = Math.min(images, Math.max(0, freeImagesPerMonth - (quota?.usedImages ?? 0)));
      const paid = images - free;
      await tx.$executeRaw`
        UPDATE "vision_quota_months"
        SET "usedImages" = "usedImages" + ${images}, "freeLimit" = ${freeImagesPerMonth}, "updatedAt" = now()
        WHERE "month" = ${month}`;

      await tx.ocrUsage.update({
        where: { id: usageId },
        data: {
          extractionId,
          status: 'RECORDED',
          engine,
          model: null,
          images,
          freeImages: free,
          paidImages: paid,
          costUsd: new Prisma.Decimal((paid * pricePer1000Usd) / 1000),
          unitPriceUsd: new Prisma.Decimal(pricePer1000Usd),
          quotaMonth: month,
          recordedAt: new Date(),
        },
      });
    });
  }

  /**
   * Dòng của một job, ưu tiên id thật. Khi bản nháp còn giữ id cũ mà OCR đã chạy lại sang id mới, chuyển dòng chờ
   * sang id mới (hoặc bỏ dòng chờ trùng) để không tính hai lần.
   */
  private async rowFor(
    requestedExtractionId: string | null,
    extractionId: string,
    kind: UsageKind,
    draftId: string,
    fallbackUserId: string,
  ) {
    const existing = await this.prisma.ocrUsage.findUnique({
      where: { extractionId_kind: { extractionId, kind: kind as OcrUsageKind } },
    });
    if (existing) {
      if (requestedExtractionId && requestedExtractionId !== extractionId) {
        await this.prisma.ocrUsage.deleteMany({
          where: { extractionId: requestedExtractionId, kind: kind as OcrUsageKind, status: 'PENDING' },
        });
      }
      return existing;
    }
    if (requestedExtractionId && requestedExtractionId !== extractionId) {
      const pending = await this.prisma.ocrUsage.findUnique({
        where: { extractionId_kind: { extractionId: requestedExtractionId, kind: kind as OcrUsageKind } },
      });
      if (pending) {
        return this.prisma.ocrUsage.update({
          where: { id: pending.id },
          data: { extractionId },
        });
      }
    }
    return this.prisma.ocrUsage.create({
      data: { extractionId, draftId, userId: fallbackUserId, kind: kind as OcrUsageKind, status: 'PENDING' },
    });
  }
}
