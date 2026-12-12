import type { Prisma } from '@prisma/client';
import {
  OCR_EXTRACTION_MAX_TOKENS_DEFAULT,
  OCR_EXTRACTION_MAX_TOKENS_DESCRIPTION,
  OCR_EXTRACTION_MAX_TOKENS_KEY,
} from '../modules/feature-system-setting/ocr-setting-fields';

/** Một hàng seed của bảng `system_settings`. `value: null` = bí mật chưa cấp (lưu JSON null). */
export type SystemSettingSeed = {
  key: string;
  value: Prisma.InputJsonValue | null;
  type: 'string' | 'integer' | 'number' | 'boolean';
  metadata: { description: string; unit?: string; secret?: true };
};

/**
 * Nhóm "ocr": tên key là hợp đồng với repo pharmacy-ocr (runtime_config/parse_runtime_config_rows.py).
 * Backend seed ở đây và cho sửa qua `/system-settings/ocr` (modules/feature-system-setting): thêm key thì sửa cả hai.
 */
export const OCR_SYSTEM_SETTING_DEFAULTS: SystemSettingSeed[] = [
  {
    key: 'ocr.upload.max_images',
    value: 20,
    type: 'integer',
    metadata: { description: 'Số ảnh tờ HDSD tối đa mỗi lần tải' },
  },
  {
    key: 'ocr.upload.max_image_mb',
    value: 5,
    type: 'integer',
    metadata: { description: 'Dung lượng tối đa mỗi ảnh tờ HDSD', unit: 'MiB' },
  },
  {
    key: 'ocr.upload.max_document_mb',
    value: 20,
    type: 'integer',
    metadata: { description: 'Dung lượng tối đa tài liệu HDSD (PDF/DOCX)', unit: 'MiB' },
  },
  {
    key: 'ocr.upload.max_pdf_pages',
    value: 30,
    type: 'integer',
    metadata: { description: 'Số trang tối đa của một PDF tờ HDSD' },
  },
  {
    key: 'ocr.upload.max_import_leaflets',
    value: 20,
    type: 'integer',
    metadata: { description: 'Số thuốc tối đa mỗi lần nhập HDSD hàng loạt' },
  },
  {
    key: 'ocr.upload.max_import_mb',
    value: 100,
    type: 'integer',
    metadata: { description: 'Dung lượng tối đa file nhập HDSD hàng loạt', unit: 'MiB' },
  },
  {
    key: 'ocr.engine',
    value: 'vision',
    type: 'string',
    metadata: { description: 'Engine nhận dạng chữ: vision hoặc local' },
  },
  {
    key: 'ocr.vision.api_key',
    value: null,
    type: 'string',
    metadata: { description: 'API key Google Cloud Vision', secret: true },
  },
  {
    key: 'ocr.vision.timeout_seconds',
    value: 60,
    type: 'number',
    metadata: { description: 'Timeout gọi Google Cloud Vision', unit: 's' },
  },
  {
    key: 'ocr.vision.price_per_1000_usd',
    value: 1.5,
    type: 'number',
    metadata: { description: 'Đơn giá Google Cloud Vision', unit: 'USD / 1.000 ảnh' },
  },
  {
    key: 'ocr.vision.free_images_per_month',
    value: 1000,
    type: 'integer',
    metadata: { description: 'Số ảnh Google Cloud Vision miễn phí mỗi tháng của cả hệ thống' },
  },
  {
    key: 'ocr.extraction.provider',
    value: 'openrouter',
    type: 'string',
    metadata: { description: 'Provider trích xuất trường (đã triển khai: openrouter)' },
  },
  {
    key: 'ocr.extraction.model',
    value: 'deepseek/deepseek-v4-flash',
    type: 'string',
    metadata: { description: 'Model trích xuất trường' },
  },
  {
    key: 'ocr.extraction.base_url',
    value: 'https://openrouter.ai/api/v1',
    type: 'string',
    metadata: { description: 'URL API của provider trích xuất' },
  },
  {
    key: 'ocr.extraction.api_key',
    value: null,
    type: 'string',
    metadata: { description: 'API key của provider trích xuất', secret: true },
  },
  {
    key: 'ocr.extraction.timeout_seconds',
    value: 180,
    type: 'number',
    metadata: { description: 'Timeout gọi provider trích xuất', unit: 's' },
  },
  {
    key: OCR_EXTRACTION_MAX_TOKENS_KEY,
    value: OCR_EXTRACTION_MAX_TOKENS_DEFAULT,
    type: 'integer',
    metadata: { description: OCR_EXTRACTION_MAX_TOKENS_DESCRIPTION, unit: 'token' },
  },
  {
    key: 'ocr.section_split.enabled',
    value: false,
    type: 'boolean',
    metadata: { description: 'Tách đoạn theo tiêu đề' },
  },
  {
    key: 'ocr.section_split.min_found',
    value: 3,
    type: 'integer',
    metadata: { description: 'Số tiêu đề tối thiểu để dùng kết quả tách đoạn' },
  },
  {
    key: 'ocr.image.max_side',
    value: 2400,
    type: 'integer',
    metadata: { description: 'Cạnh dài tối đa sau khi tối ưu ảnh', unit: 'px' },
  },
  {
    key: 'ocr.image.quality',
    value: 85,
    type: 'integer',
    metadata: { description: 'Chất lượng WebP khi tối ưu ảnh (1-100)' },
  },
  {
    key: 'ocr.feedback.minor_edit_threshold',
    value: 0.9,
    type: 'number',
    metadata: { description: 'Độ tương đồng tối thiểu để coi là sửa nhẹ' },
  },
];

/**
 * Nhóm "dqg": liên thông CSDL Dược. Giá trị mặc định cố định (sandbox, 3 luồng, 5 req/s); sửa ở Cài đặt → Liên thông CSDL Dược.
 * Khoá bí mật `DQG_SECRET_KEY` và cờ cron KHÔNG nằm trong DB (giữ ở env).
 */
export function buildDqgSystemSettingDefaults(): SystemSettingSeed[] {
  return [
    {
      key: 'dqg.source_url',
      value: 'https://api-sandbox.csdlduoc.com.vn/v2',
      type: 'string',
      metadata: { description: 'URL API CSDL Dược (gồm /v2)' },
    },
    {
      key: 'dqg.sync_concurrency',
      value: 3,
      type: 'integer',
      metadata: { description: 'Số trang tải song song khi đồng bộ thuốc (1-10)' },
    },
    {
      key: 'dqg.sync_rps',
      value: 5,
      type: 'number',
      metadata: { description: 'Số request tối đa mỗi giây tới CSDL Dược (1-50)', unit: 'req/s' },
    },
    {
      key: 'dqg.sync_history_retention_days',
      value: 30,
      type: 'integer',
      metadata: {
        description: 'Số ngày giữ danh sách thuốc/đơn vị chi tiết của mỗi đợt đồng bộ (7-365)',
        unit: 'ngày',
      },
    },
    {
      key: 'dqg.sync_cron_enabled',
      value: false,
      type: 'boolean',
      metadata: { description: 'Lịch tự động đồng bộ thuốc (INCREMENTAL 01:00 hằng ngày, FULL 02:00 Chủ nhật)' },
    },
  ];
}
