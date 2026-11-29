import type { Prisma } from '@prisma/client';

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
    key: 'ocr.extraction.provider',
    value: 'deepseek',
    type: 'string',
    metadata: { description: 'Provider trích xuất trường (đã triển khai: deepseek)' },
  },
  {
    key: 'ocr.extraction.model',
    value: 'deepseek-chat',
    type: 'string',
    metadata: { description: 'Model trích xuất trường' },
  },
  {
    key: 'ocr.extraction.base_url',
    value: 'https://api.deepseek.com',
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
 * Nhóm "dqg": liên thông CSDL Dược. Giá trị mặc định lấy từ env hiện có để đổi sang DB không làm đổi hành vi.
 * Khoá bí mật `DQG_SECRET_KEY` và cờ cron KHÔNG nằm trong DB (giữ ở env).
 */
export function buildDqgSystemSettingDefaults(env: NodeJS.ProcessEnv = process.env): SystemSettingSeed[] {
  const num = (raw: string | undefined, fallback: number) =>
    raw !== undefined && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
  return [
    {
      key: 'dqg.source_url',
      value: env.DRUG_SOURCE_URL?.trim() || 'https://api-sandbox.csdlduoc.com.vn/v2',
      type: 'string',
      metadata: { description: 'URL API CSDL Dược (gồm /v2)' },
    },
    {
      key: 'dqg.sync_concurrency',
      value: num(env.DRUG_SYNC_CONCURRENCY, 3),
      type: 'integer',
      metadata: { description: 'Số trang tải song song khi đồng bộ thuốc (1-10)' },
    },
    {
      key: 'dqg.sync_rps',
      value: num(env.DRUG_SYNC_RPS, 5),
      type: 'number',
      metadata: { description: 'Số request tối đa mỗi giây tới CSDL Dược (1-50)', unit: 'req/s' },
    },
  ];
}
