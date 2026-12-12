import type { Prisma } from '@prisma/client';
import type { AuditJson } from 'src/providers/audit-log/audit-log.types';
import type { OcrSettingsResponse, OcrVisionQuotaResponse } from './dtos/ocr-settings.response';
import type { UpdateOcrSettingsRequest } from './dtos/update-ocr-settings.request';
import {
  OCR_EXTRACTION_MAX_TOKENS_DEFAULT, OCR_EXTRACTION_MAX_TOKENS_KEY,
  OCR_SETTING_FIELDS, OCR_UPLOAD_MAX_DOCUMENT_MB_KEY, OCR_UPLOAD_MAX_IMAGES_KEY, OCR_UPLOAD_MAX_IMAGE_MB_KEY,
  OCR_UPLOAD_MAX_PDF_PAGES_KEY, OCR_UPLOAD_MAX_IMPORT_LEAFLETS_KEY, OCR_UPLOAD_MAX_IMPORT_MB_KEY,
  OCR_VISION_DEFAULT_FREE_IMAGES_PER_MONTH, OCR_VISION_DEFAULT_PRICE_PER_1000_USD,
  OCR_VISION_FREE_IMAGES_PER_MONTH_KEY, OCR_VISION_PRICE_PER_1000_KEY, type OcrSettingField,
} from './ocr-setting-fields';

/** Giá trị của các dòng nhóm "ocr", theo key. */
export type OcrSettingRows = Map<string, Prisma.JsonValue>;
export type OcrSettingValue = string | number | boolean;
export type OcrSettingChange = Pick<OcrSettingField, 'key' | 'secret'> & { value: OcrSettingValue };

/** Ghi vào nhật ký thay cho giá trị bí mật. */
const SECRET_AUDIT_MARK = 'đã thay';

export function toOcrSettingsResponse(
  rows: OcrSettingRows,
  quota?: OcrVisionQuotaResponse,
): OcrSettingsResponse {
  // Ép kiểu theo hợp đồng; DB sai kiểu (sửa bằng SQL) thì trả nguyên để người dùng thấy và sửa.
  const read = <T extends OcrSettingValue>(key: string): T | null => {
    const value = rows.get(key);
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? (value as T) : null;
  };
  // Chuỗi rỗng = chưa cấp, giống cách dịch vụ OCR đọc key.
  const configured = (key: string): boolean => {
    const value = rows.get(key);
    return typeof value === 'string' && value.trim() !== '';
  };
  const freeLimit = read<number>(OCR_VISION_FREE_IMAGES_PER_MONTH_KEY) ?? OCR_VISION_DEFAULT_FREE_IMAGES_PER_MONTH;

  return {
    engine: read<string>('ocr.engine'),
    upload: {
      maxImages: read<number>(OCR_UPLOAD_MAX_IMAGES_KEY),
      maxImageMb: read<number>(OCR_UPLOAD_MAX_IMAGE_MB_KEY),
      maxDocumentMb: read<number>(OCR_UPLOAD_MAX_DOCUMENT_MB_KEY),
      maxPdfPages: read<number>(OCR_UPLOAD_MAX_PDF_PAGES_KEY),
      maxImportLeaflets: read<number>(OCR_UPLOAD_MAX_IMPORT_LEAFLETS_KEY),
      maxImportMb: read<number>(OCR_UPLOAD_MAX_IMPORT_MB_KEY),
    },
    vision: {
      apiKeyConfigured: configured('ocr.vision.api_key'),
      timeoutSeconds: read<number>('ocr.vision.timeout_seconds'),
      pricePer1000Usd: read<number>(OCR_VISION_PRICE_PER_1000_KEY) ?? OCR_VISION_DEFAULT_PRICE_PER_1000_USD,
      freeImagesPerMonth: freeLimit,
    },
    visionQuota: quota ?? { month: '', freeLimit, usedImages: 0, remainingFree: freeLimit },
    extraction: {
      provider: read<string>('ocr.extraction.provider'),
      model: read<string>('ocr.extraction.model'),
      baseUrl: read<string>('ocr.extraction.base_url'),
      apiKeyConfigured: configured('ocr.extraction.api_key'),
      timeoutSeconds: read<number>('ocr.extraction.timeout_seconds'),
      maxTokens: rows.has(OCR_EXTRACTION_MAX_TOKENS_KEY)
        ? read<number>(OCR_EXTRACTION_MAX_TOKENS_KEY)
        : OCR_EXTRACTION_MAX_TOKENS_DEFAULT,
    },
    sectionSplit: {
      enabled: read<boolean>('ocr.section_split.enabled'),
      minFound: read<number>('ocr.section_split.min_found'),
    },
    image: {
      maxSide: read<number>('ocr.image.max_side'),
      quality: read<number>('ocr.image.quality'),
    },
    feedback: { minorEditThreshold: read<number>('ocr.feedback.minor_edit_threshold') },
  };
}

/** Body đã qua ValidationPipe → map "nhóm.trường" → giá trị, chỉ gồm trường được gửi. */
export function flattenOcrUpdate(dto: UpdateOcrSettingsRequest): Map<string, OcrSettingValue> {
  const body = dto as unknown as Record<string, unknown>;
  const updates = new Map<string, OcrSettingValue>();
  for (const { path } of OCR_SETTING_FIELDS) {
    const [head, field] = path.split('.');
    const value = field === undefined ? body[head] : (body[head] as Record<string, unknown> | undefined)?.[field];
    if (value !== undefined) updates.set(path, value as OcrSettingValue);
  }
  return updates;
}

/**
 * Những dòng cần ghi và ảnh chụp trước/sau cho nhật ký (chỉ trường đổi). Bí mật gửi lên luôn tính là đổi (không so
 * giá trị) và không bao giờ vào `before`/`after`.
 */
export function diffOcrUpdate(rows: OcrSettingRows, updates: Map<string, OcrSettingValue>) {
  const changes: OcrSettingChange[] = [];
  const before: Record<string, AuditJson> = {};
  const after: Record<string, AuditJson> = {};

  for (const { key, path, secret } of OCR_SETTING_FIELDS) {
    const value = updates.get(path);
    if (value === undefined) continue;
    if (secret) {
      after[path] = SECRET_AUDIT_MARK;
    } else {
      const current = rows.get(key) ?? null;
      if (current === value) continue;
      before[path] = current as AuditJson;
      after[path] = value;
    }
    changes.push({ key, secret, value });
  }

  return { changes, before, after };
}
