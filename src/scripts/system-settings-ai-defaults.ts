import { AI_SUMMARY_DEFAULTS } from '../modules/feature-system-setting/ai-setting-fields';
import type { SystemSettingSeed } from './system-settings-ocr-defaults';

/**
 * Nhóm "ai": thẻ tóm tắt sức khỏe khách hàng. Backend seed ở đây, cho sửa qua `/system-settings/ai`
 * (modules/feature-system-setting) và tự đọc lại để gọi LLM: thêm key thì sửa cả `ai-setting-fields.ts`.
 */
export const AI_SYSTEM_SETTING_DEFAULTS: SystemSettingSeed[] = [
  {
    key: 'ai.summary.enabled',
    value: AI_SUMMARY_DEFAULTS.enabled,
    type: 'boolean',
    metadata: { description: 'Bật AI tóm tắt sức khỏe khách hàng' },
  },
  {
    key: 'ai.summary.base_url',
    value: AI_SUMMARY_DEFAULTS.baseUrl,
    type: 'string',
    metadata: { description: 'URL API LLM tương thích OpenAI (không gồm /chat/completions)' },
  },
  {
    key: 'ai.summary.model',
    value: AI_SUMMARY_DEFAULTS.model,
    type: 'string',
    metadata: { description: 'Model dùng để tóm tắt' },
  },
  {
    key: 'ai.summary.api_key',
    value: null,
    type: 'string',
    metadata: { description: 'API key của LLM tóm tắt', secret: true },
  },
  {
    key: 'ai.summary.timeout_ms',
    value: AI_SUMMARY_DEFAULTS.timeoutMs,
    type: 'integer',
    metadata: { description: 'Timeout gọi LLM tóm tắt', unit: 'ms' },
  },
];
