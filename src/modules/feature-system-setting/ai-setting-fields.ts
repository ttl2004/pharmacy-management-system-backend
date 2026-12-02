/**
 * Cấu hình AI trong bảng `system_settings` (nhóm "ai"). Hiện chỉ có thẻ tóm tắt sức khỏe khách hàng ("ai.summary.*").
 * Backend gọi LLM trực tiếp (API tương thích OpenAI), nên backend vừa seed vừa đọc các key này.
 */
export const AI_SETTING_GROUP = 'ai';
/** `audit_logs.entityId` là uuid mà nhóm cấu hình không có id: dùng id cố định, đã có log thì không đổi. */
export const AI_SETTING_AUDIT_ENTITY_ID = 'c3456304-b0f8-4f83-bcda-e051639438dc';

export const AI_API_KEY_MAX_LENGTH = 500;
export const AI_MODEL_MAX_LENGTH = 100;
/** Timeout tính bằng mili giây. Dưới 1 giây thì LLM nào cũng hết giờ; trên 2 phút thì treo màn khách quá lâu. */
export const AI_MIN_TIMEOUT_MS = 1_000;
export const AI_MAX_TIMEOUT_MS = 120_000;

/** Giá trị mặc định của nhóm summary: dùng cho seed và cho `getSummaryConfig` khi giá trị trong DB sai kiểu. */
export const AI_SUMMARY_DEFAULTS = {
  enabled: false,
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  timeoutMs: 20_000,
} as const;

export type AiSettingField = {
  key: string;
  /** Tên trường API dạng "nhóm.trường", dùng chung cho đọc, ghi và nhật ký thao tác. */
  path: string;
  /** Bí mật: chỉ ghi, không bao giờ trả ra ngoài hay ghi vào nhật ký. */
  secret: boolean;
};

export const AI_SETTING_FIELDS: readonly AiSettingField[] = [
  { key: 'ai.summary.enabled', path: 'summary.enabled', secret: false },
  { key: 'ai.summary.base_url', path: 'summary.baseUrl', secret: false },
  { key: 'ai.summary.model', path: 'summary.model', secret: false },
  { key: 'ai.summary.api_key', path: 'summary.apiKey', secret: true },
  { key: 'ai.summary.timeout_ms', path: 'summary.timeoutMs', secret: false },
];
