import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import type { OcrSettingsResponse, OcrUploadLimitsResponse, OcrVisionQuotaResponse } from './dtos/ocr-settings.response';
import type { UpdateOcrSettingsRequest } from './dtos/update-ocr-settings.request';
import {
  OCR_EXTRACTION_MAX_TOKENS_DESCRIPTION, OCR_EXTRACTION_MAX_TOKENS_KEY,
  OCR_SETTING_AUDIT_ENTITY_ID, OCR_SETTING_FIELDS, OCR_SETTING_GROUP, OCR_UPLOAD_FILE_COUNT_MAX,
  OCR_UPLOAD_IMAGE_MB_MAX, OCR_UPLOAD_MAX_IMAGES_KEY, OCR_UPLOAD_MAX_IMAGE_MB_KEY,
  OCR_UPLOAD_DOCUMENT_MB_MAX, OCR_UPLOAD_MAX_DOCUMENT_MB_KEY, OCR_UPLOAD_MAX_PDF_PAGES_KEY, OCR_UPLOAD_PDF_PAGES_MAX,
  OCR_UPLOAD_MAX_IMPORT_LEAFLETS_KEY, OCR_UPLOAD_MAX_IMPORT_MB_KEY, OCR_UPLOAD_IMPORT_LEAFLETS_MAX, OCR_UPLOAD_IMPORT_MB_MAX,
  OCR_VISION_DEFAULT_FREE_IMAGES_PER_MONTH, OCR_VISION_DEFAULT_PRICE_PER_1000_USD,
  OCR_VISION_FREE_IMAGES_PER_MONTH_KEY, OCR_VISION_PRICE_PER_1000_KEY,
} from './ocr-setting-fields';
import { vietnamMonthKey, visionQuotaView } from './vision-quota';
import {
  diffOcrUpdate,
  flattenOcrUpdate,
  toOcrSettingsResponse,
  type OcrSettingChange,
  type OcrSettingRows,
  type OcrSettingValue,
} from './ocr-settings.mapper';

/** Mỗi câu lệnh ~100 ms qua pooler, một lần lưu tối đa ~15 câu: nới hơn mặc định 5 s. */
const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;

/**
 * Đọc và sửa cấu hình OCR trong `system_settings`. Chỉ cập nhật dòng đã seed, không tạo dòng mới
 * (trừ `ocr.extraction.max_tokens`: khoá tuỳ chọn, chưa có thì tạo khi lưu).
 * Dịch vụ OCR đọc lại bảng trước mỗi job nên không cần báo gì cho nó sau khi lưu.
 */
@Injectable()
export class OcrSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  async get(): Promise<OcrSettingsResponse> {
    const rows = await this.readRows(this.prisma);
    return toOcrSettingsResponse(rows, await this.readVisionQuota(this.prisma, rows));
  }

  /** Đơn giá và hạn mức miễn phí Vision đang áp dụng; dùng khi ghi chi phí từng lượt OCR. */
  async getVisionPricing(): Promise<{ pricePer1000Usd: number; freeImagesPerMonth: number }> {
    return this.visionPricing(await this.readRows(this.prisma));
  }

  /** Quỹ Vision của tháng hiện tại cho màn thống kê. */
  async getVisionQuota(): Promise<OcrVisionQuotaResponse> {
    const rows = await this.readRows(this.prisma);
    return this.readVisionQuota(this.prisma, rows);
  }

  async getUploadLimits(): Promise<OcrUploadLimitsResponse> {
    const rows = await this.prisma.systemSetting.findMany({
      where: {
        group: OCR_SETTING_GROUP,
        key: {
          in: [
            OCR_UPLOAD_MAX_IMAGES_KEY, OCR_UPLOAD_MAX_IMAGE_MB_KEY,
            OCR_UPLOAD_MAX_DOCUMENT_MB_KEY, OCR_UPLOAD_MAX_PDF_PAGES_KEY,
            OCR_UPLOAD_MAX_IMPORT_LEAFLETS_KEY, OCR_UPLOAD_MAX_IMPORT_MB_KEY,
          ],
        },
      },
      select: { key: true, value: true },
    });
    const values = new Map(rows.map(({ key, value }) => [key, value]));
    const readLimit = (key: string, maximum: number, fallback?: number): number => {
      if (!values.has(key)) {
        if (fallback !== undefined) return fallback;
        throw new ErrorException({ code: ErrorCode.SYSTEM_SETTINGS_NOT_SEEDED, message: 'Chưa có cấu hình giới hạn tải ảnh OCR' });
      }
      const value = values.get(key);
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > maximum) {
        throw new ErrorException({ code: ErrorCode.OCR_SERVICE_UNAVAILABLE, message: 'Giới hạn tải ảnh OCR không hợp lệ' });
      }
      return value;
    };
    return {
      maxImages: readLimit(OCR_UPLOAD_MAX_IMAGES_KEY, OCR_UPLOAD_FILE_COUNT_MAX),
      maxImageMb: readLimit(OCR_UPLOAD_MAX_IMAGE_MB_KEY, OCR_UPLOAD_IMAGE_MB_MAX),
      maxDocumentMb: readLimit(OCR_UPLOAD_MAX_DOCUMENT_MB_KEY, OCR_UPLOAD_DOCUMENT_MB_MAX),
      maxPdfPages: readLimit(OCR_UPLOAD_MAX_PDF_PAGES_KEY, OCR_UPLOAD_PDF_PAGES_MAX),
      maxImportLeaflets: readLimit(OCR_UPLOAD_MAX_IMPORT_LEAFLETS_KEY, OCR_UPLOAD_IMPORT_LEAFLETS_MAX, 20),
      maxImportMb: readLimit(OCR_UPLOAD_MAX_IMPORT_MB_KEY, OCR_UPLOAD_IMPORT_MB_MAX, 100),
    };
  }

  async update(dto: UpdateOcrSettingsRequest, actor: RequestActor): Promise<OcrSettingsResponse> {
    const updates = flattenOcrUpdate(dto);
    const quotaUsed = dto.visionQuota?.usedImages;
    return this.prisma.$transaction(async (tx) => {
      const rows = await this.readRows(tx);
      this.assertBaseUrlChangeHasApiKey(rows, updates);

      const { changes, before, after } = diffOcrUpdate(rows, updates);
      const currentQuota = await this.readVisionQuota(tx, rows);
      if (quotaUsed !== undefined) {
        before['visionQuota.usedImages'] = currentQuota.usedImages;
        after['visionQuota.usedImages'] = quotaUsed;
      }
      if (!changes.length && quotaUsed === undefined) return toOcrSettingsResponse(rows, currentQuota);

      for (const change of changes) {
        await this.write(tx, change);
        rows.set(change.key, change.value);
      }
      if (quotaUsed !== undefined) {
        await this.writeVisionQuota(tx, rows, quotaUsed, actor.user.userId);
      }
      // Đổi hạn mức miễn phí thì áp cho tháng hiện tại ngay, không đợi lượt OCR kế tiếp.
      if (updates.has('vision.freeImagesPerMonth')) await this.syncVisionQuotaLimit(tx, rows);
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'SYSTEM_SETTING.UPDATED',
          entityType: 'system_setting',
          entityId: OCR_SETTING_AUDIT_ENTITY_ID,
          entityLabel: 'Cấu hình OCR',
          branchIds: [],
          before: Object.keys(before).length ? before : null,
          after,
        },
      ]);
      return toOcrSettingsResponse(rows, await this.readVisionQuota(tx, rows));
    }, TX_OPTIONS);
  }

  private visionPricing(rows: OcrSettingRows): { pricePer1000Usd: number; freeImagesPerMonth: number } {
    const price = rows.get(OCR_VISION_PRICE_PER_1000_KEY);
    const free = rows.get(OCR_VISION_FREE_IMAGES_PER_MONTH_KEY);
    return {
      pricePer1000Usd:
        typeof price === 'number' && Number.isFinite(price) && price >= 0
          ? price
          : OCR_VISION_DEFAULT_PRICE_PER_1000_USD,
      freeImagesPerMonth:
        typeof free === 'number' && Number.isInteger(free) && free >= 0
          ? free
          : OCR_VISION_DEFAULT_FREE_IMAGES_PER_MONTH,
    };
  }

  private async readVisionQuota(
    db: Prisma.TransactionClient,
    rows: OcrSettingRows,
  ): Promise<OcrVisionQuotaResponse> {
    const month = vietnamMonthKey();
    const row = await db.visionQuotaMonth.findUnique({ where: { month } });
    const { freeImagesPerMonth } = this.visionPricing(rows);
    return visionQuotaView(month, freeImagesPerMonth, row?.usedImages ?? 0);
  }

  private async writeVisionQuota(
    tx: Prisma.TransactionClient,
    rows: OcrSettingRows,
    usedImages: number,
    updatedBy: string,
  ): Promise<void> {
    const { freeImagesPerMonth } = this.visionPricing(rows);
    const month = vietnamMonthKey();
    await tx.visionQuotaMonth.upsert({
      where: { month },
      create: { month, freeLimit: freeImagesPerMonth, usedImages, updatedBy },
      update: { freeLimit: freeImagesPerMonth, usedImages, updatedBy },
    });
  }

  private async syncVisionQuotaLimit(tx: Prisma.TransactionClient, rows: OcrSettingRows): Promise<void> {
    const { freeImagesPerMonth } = this.visionPricing(rows);
    const month = vietnamMonthKey();
    await tx.visionQuotaMonth.upsert({
      where: { month },
      create: { month, freeLimit: freeImagesPerMonth, usedImages: 0 },
      update: { freeLimit: freeImagesPerMonth },
    });
  }

  private async readRows(db: Prisma.TransactionClient): Promise<OcrSettingRows> {
    const found = await db.systemSetting.findMany({
      where: { group: OCR_SETTING_GROUP },
      select: { key: true, value: true },
    });
    const rows: OcrSettingRows = new Map(found.map((row) => [row.key, row.value]));
    if (OCR_SETTING_FIELDS.some(({ key }) => key !== OCR_EXTRACTION_MAX_TOKENS_KEY && !rows.has(key))) {
      throw new ErrorException({
        code: ErrorCode.SYSTEM_SETTINGS_NOT_SEEDED,
        message: 'Chưa có cấu hình OCR, cần chạy seed:system-settings',
      });
    }
    return rows;
  }

  /**
   * Dịch vụ OCR gửi key trích xuất tới `base_url`. Đổi URL mà giữ key cũ thì người có quyền sửa có thể trỏ về máy
   * chủ của họ để lấy key, nên đổi URL bắt buộc nhập lại key.
   */
  private assertBaseUrlChangeHasApiKey(rows: OcrSettingRows, updates: Map<string, OcrSettingValue>): void {
    const next = updates.get('extraction.baseUrl');
    if (next === undefined || updates.has('extraction.apiKey')) return;
    const current = rows.get('ocr.extraction.base_url');
    if (typeof current === 'string' && current.trim() === next) return;
    throw new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message: 'Đổi URL API thì phải nhập lại API key' });
  }

  private async write(tx: Prisma.TransactionClient, { key, value, secret }: OcrSettingChange): Promise<void> {
    try {
      if (key === OCR_EXTRACTION_MAX_TOKENS_KEY) {
        await tx.systemSetting.upsert({
          where: { key },
          create: {
            key,
            value,
            type: 'integer',
            group: OCR_SETTING_GROUP,
            metadata: { description: OCR_EXTRACTION_MAX_TOKENS_DESCRIPTION, unit: 'token' },
          },
          update: { value },
        });
        return;
      }
      await tx.systemSetting.update({ where: { key }, data: { value } });
    } catch (error) {
      if (!secret) throw error;
      // Lỗi Prisma/Postgres có thể chép nguyên giá trị vào message rồi ra log 5xx: bỏ message gốc, chỉ giữ tên key.
      throw new Error(`Không lưu được ${key} (${error instanceof Error ? error.name : 'lỗi không rõ'})`);
    }
  }
}
