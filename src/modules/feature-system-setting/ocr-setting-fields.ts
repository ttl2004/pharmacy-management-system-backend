/**
 * Cấu hình OCR trong bảng `system_settings` (nhóm "ocr"). Tên key và kiểu dữ liệu là hợp đồng với repo
 * pharmacy-ocr (runtime_config/parse_runtime_config_rows.py): backend chỉ sửa giá trị, không tạo hay đổi key.
 */
export const OCR_SETTING_GROUP = 'ocr';
/** `audit_logs.entityId` là uuid mà nhóm cấu hình không có id: dùng id cố định, đã có log thì không đổi. */
export const OCR_SETTING_AUDIT_ENTITY_ID = '00000000-0000-4000-8000-000000000001';

/** Engine được phép chọn. Image OCR production chỉ có Google Vision: thêm 'local' khi image có cài OCR local. */
export const OCR_ENGINES = ['vision'] as const;

/** Provider trích xuất trường mà dịch vụ OCR đã triển khai. Chi phí lấy từ `usage.cost` của OpenRouter. */
export const OCR_EXTRACTION_PROVIDERS = ['openrouter'] as const;

/** Giá Vision và hạn mức miễn phí khi chưa có dòng cấu hình (bản cũ chưa seed). */
export const OCR_VISION_DEFAULT_PRICE_PER_1000_USD = 1.5;
export const OCR_VISION_DEFAULT_FREE_IMAGES_PER_MONTH = 1000;
export const OCR_VISION_PRICE_PER_1000_KEY = 'ocr.vision.price_per_1000_usd';
export const OCR_VISION_FREE_IMAGES_PER_MONTH_KEY = 'ocr.vision.free_images_per_month';

export const OCR_API_KEY_MAX_LENGTH = 500;
export const OCR_MODEL_MAX_LENGTH = 100;
/** Timeout là số giây nguyên. Ngắn hơn mức này thì job OCR nào cũng hết giờ. */
export const OCR_MIN_TIMEOUT_SECONDS = 5;
export const OCR_MAX_TIMEOUT_SECONDS = 3600;
/** Trần token câu trả lời của mô hình khi trích trường; thiếu dòng trong DB thì dùng mặc định. */
export const OCR_EXTRACTION_MAX_TOKENS_KEY = 'ocr.extraction.max_tokens';
export const OCR_EXTRACTION_MAX_TOKENS_DEFAULT = 16000;
export const OCR_EXTRACTION_MAX_TOKENS_MIN = 4000;
export const OCR_EXTRACTION_MAX_TOKENS_MAX = 64000;
export const OCR_EXTRACTION_MAX_TOKENS_DESCRIPTION = 'Số token tối đa của câu trả lời khi trích trường';
/** Cạnh lớn nhất mà WebP mã hoá được. */
export const OCR_MAX_IMAGE_SIDE = 16383;
/** Starlette nhận tối đa 1000 file khi đọc form multipart của dịch vụ OCR. */
export const OCR_UPLOAD_FILE_COUNT_MAX = 1000;
export const BYTES_PER_MIB = 1024 * 1024;
export const OCR_UPLOAD_IMAGE_MB_MAX = Math.floor(Number.MAX_SAFE_INTEGER / BYTES_PER_MIB);
export const OCR_UPLOAD_MAX_IMAGES_KEY = 'ocr.upload.max_images';
export const OCR_UPLOAD_MAX_IMAGE_MB_KEY = 'ocr.upload.max_image_mb';
export const OCR_UPLOAD_MAX_DOCUMENT_MB_KEY = 'ocr.upload.max_document_mb';
export const OCR_UPLOAD_MAX_PDF_PAGES_KEY = 'ocr.upload.max_pdf_pages';
export const OCR_UPLOAD_MAX_IMPORT_LEAFLETS_KEY = 'ocr.upload.max_import_leaflets';
export const OCR_UPLOAD_MAX_IMPORT_MB_KEY = 'ocr.upload.max_import_mb';
/** Proxy phía trước nhận tối đa 110 MiB mỗi request. */
export const OCR_UPLOAD_DOCUMENT_MB_MAX = 100;
export const OCR_UPLOAD_PDF_PAGES_MAX = 500;
/** Số thuốc tối đa một lần nhập HDSD hàng loạt (tạo lần lượt, giữ dưới proxy_read_timeout 300s). */
export const OCR_UPLOAD_IMPORT_LEAFLETS_MAX = 50;
/** Dung lượng tối đa (MiB) của file nhập HDSD hàng loạt (nginx client_max_body_size 110m). */
export const OCR_UPLOAD_IMPORT_MB_MAX = 100;

export type OcrSettingField = {
  key: string;
  /** Tên trường API dạng "nhóm.trường", dùng chung cho đọc, ghi và nhật ký thao tác. */
  path: string;
  /** Bí mật: chỉ ghi, không bao giờ trả ra ngoài hay ghi vào nhật ký. */
  secret: boolean;
};

export const OCR_SETTING_FIELDS: readonly OcrSettingField[] = [
  { key: 'ocr.engine', path: 'engine', secret: false },
  { key: OCR_UPLOAD_MAX_IMAGES_KEY, path: 'upload.maxImages', secret: false },
  { key: OCR_UPLOAD_MAX_IMAGE_MB_KEY, path: 'upload.maxImageMb', secret: false },
  { key: OCR_UPLOAD_MAX_DOCUMENT_MB_KEY, path: 'upload.maxDocumentMb', secret: false },
  { key: OCR_UPLOAD_MAX_PDF_PAGES_KEY, path: 'upload.maxPdfPages', secret: false },
  { key: OCR_UPLOAD_MAX_IMPORT_LEAFLETS_KEY, path: 'upload.maxImportLeaflets', secret: false },
  { key: OCR_UPLOAD_MAX_IMPORT_MB_KEY, path: 'upload.maxImportMb', secret: false },
  { key: 'ocr.vision.api_key', path: 'vision.apiKey', secret: true },
  { key: 'ocr.vision.timeout_seconds', path: 'vision.timeoutSeconds', secret: false },
  { key: OCR_VISION_PRICE_PER_1000_KEY, path: 'vision.pricePer1000Usd', secret: false },
  { key: OCR_VISION_FREE_IMAGES_PER_MONTH_KEY, path: 'vision.freeImagesPerMonth', secret: false },
  { key: 'ocr.extraction.provider', path: 'extraction.provider', secret: false },
  { key: 'ocr.extraction.model', path: 'extraction.model', secret: false },
  { key: 'ocr.extraction.base_url', path: 'extraction.baseUrl', secret: false },
  { key: 'ocr.extraction.api_key', path: 'extraction.apiKey', secret: true },
  { key: 'ocr.extraction.timeout_seconds', path: 'extraction.timeoutSeconds', secret: false },
  { key: OCR_EXTRACTION_MAX_TOKENS_KEY, path: 'extraction.maxTokens', secret: false },
  { key: 'ocr.section_split.enabled', path: 'sectionSplit.enabled', secret: false },
  { key: 'ocr.section_split.min_found', path: 'sectionSplit.minFound', secret: false },
  { key: 'ocr.image.max_side', path: 'image.maxSide', secret: false },
  { key: 'ocr.image.quality', path: 'image.quality', secret: false },
  { key: 'ocr.feedback.minor_edit_threshold', path: 'feedback.minorEditThreshold', secret: false },
];
