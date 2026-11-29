/**
 * Cấu hình OCR trong bảng `system_settings` (nhóm "ocr"). Tên key và kiểu dữ liệu là hợp đồng với repo
 * pharmacy-ocr (runtime_config/parse_runtime_config_rows.py): backend chỉ sửa giá trị, không tạo hay đổi key.
 */
export const OCR_SETTING_GROUP = 'ocr';

/** Engine được phép chọn. Image OCR production chỉ có Google Vision: thêm 'local' khi image có cài OCR local. */
export const OCR_ENGINES = ['vision'] as const;

/** Provider trích xuất trường mà dịch vụ OCR đã triển khai. */
export const OCR_EXTRACTION_PROVIDERS = ['deepseek'] as const;

export const OCR_API_KEY_MAX_LENGTH = 500;
export const OCR_MODEL_MAX_LENGTH = 100;
/** Timeout là số giây nguyên. Ngắn hơn mức này thì job OCR nào cũng hết giờ. */
export const OCR_MIN_TIMEOUT_SECONDS = 5;
export const OCR_MAX_TIMEOUT_SECONDS = 3600;
/** Cạnh lớn nhất mà WebP mã hoá được. */
export const OCR_MAX_IMAGE_SIDE = 16383;

export type OcrSettingField = {
  key: string;
  /** Tên trường API dạng "nhóm.trường", dùng chung cho đọc, ghi và nhật ký thao tác. */
  path: string;
  /** Bí mật: chỉ ghi, không bao giờ trả ra ngoài hay ghi vào nhật ký. */
  secret: boolean;
};

export const OCR_SETTING_FIELDS: readonly OcrSettingField[] = [
  { key: 'ocr.engine', path: 'engine', secret: false },
  { key: 'ocr.vision.api_key', path: 'vision.apiKey', secret: true },
  { key: 'ocr.vision.timeout_seconds', path: 'vision.timeoutSeconds', secret: false },
  { key: 'ocr.extraction.provider', path: 'extraction.provider', secret: false },
  { key: 'ocr.extraction.model', path: 'extraction.model', secret: false },
  { key: 'ocr.extraction.base_url', path: 'extraction.baseUrl', secret: false },
  { key: 'ocr.extraction.api_key', path: 'extraction.apiKey', secret: true },
  { key: 'ocr.extraction.timeout_seconds', path: 'extraction.timeoutSeconds', secret: false },
  { key: 'ocr.section_split.enabled', path: 'sectionSplit.enabled', secret: false },
  { key: 'ocr.section_split.min_found', path: 'sectionSplit.minFound', secret: false },
  { key: 'ocr.image.max_side', path: 'image.maxSide', secret: false },
  { key: 'ocr.image.quality', path: 'image.quality', secret: false },
  { key: 'ocr.feedback.minor_edit_threshold', path: 'feedback.minorEditThreshold', secret: false },
];
