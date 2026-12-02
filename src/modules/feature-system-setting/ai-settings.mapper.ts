import type { Prisma } from '@prisma/client';
import type { AuditJson } from 'src/providers/audit-log/audit-log.types';
import { AI_SETTING_FIELDS, AI_SUMMARY_DEFAULTS, type AiSettingField } from './ai-setting-fields';
import type { AiSettingsResponse } from './dtos/ai-settings.response';
import type { UpdateAiSettingsRequest } from './dtos/update-ai-settings.request';

/** Giá trị của các dòng nhóm "ai", theo key. */
export type AiSettingRows = Map<string, Prisma.JsonValue>;
export type AiSettingValue = string | number | boolean;
export type AiSettingChange = Pick<AiSettingField, 'key' | 'secret'> & { value: AiSettingValue };

/** Cấu hình tóm tắt dùng nội bộ (có API key thật): TUYỆT ĐỐI không đưa ra response hay nhật ký. */
export type AiSummaryConfig = { enabled: boolean; baseUrl: string; model: string; apiKey: string; timeoutMs: number };

/** Ghi vào nhật ký thay cho giá trị bí mật. */
const SECRET_AUDIT_MARK = 'đã thay';

export function toAiSettingsResponse(rows: AiSettingRows): AiSettingsResponse {
  // Ép kiểu theo hợp đồng; DB sai kiểu (sửa bằng SQL) thì trả nguyên để người dùng thấy và sửa.
  const read = <T extends AiSettingValue>(key: string): T | null => {
    const value = rows.get(key);
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? (value as T) : null;
  };
  const apiKey = rows.get('ai.summary.api_key');
  return {
    summary: {
      enabled: read<boolean>('ai.summary.enabled'),
      baseUrl: read<string>('ai.summary.base_url'),
      model: read<string>('ai.summary.model'),
      // Chuỗi rỗng = chưa cấp.
      apiKeyConfigured: typeof apiKey === 'string' && apiKey.trim() !== '',
      timeoutMs: read<number>('ai.summary.timeout_ms'),
    },
  };
}

/** Dòng DB → cấu hình dùng nội bộ. Giá trị sai kiểu quay về mặc định; `enabled` sai kiểu coi là tắt. */
export function toAiSummaryConfig(rows: AiSettingRows): AiSummaryConfig {
  const text = (key: string, fallback: string): string => {
    const value = rows.get(key);
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
  };
  const timeout = rows.get('ai.summary.timeout_ms');
  const apiKey = rows.get('ai.summary.api_key');
  return {
    enabled: rows.get('ai.summary.enabled') === true,
    baseUrl: text('ai.summary.base_url', AI_SUMMARY_DEFAULTS.baseUrl),
    model: text('ai.summary.model', AI_SUMMARY_DEFAULTS.model),
    apiKey: typeof apiKey === 'string' ? apiKey.trim() : '',
    timeoutMs: typeof timeout === 'number' && timeout > 0 ? timeout : AI_SUMMARY_DEFAULTS.timeoutMs,
  };
}

/** Body đã qua ValidationPipe → map "nhóm.trường" → giá trị, chỉ gồm trường được gửi. */
export function flattenAiUpdate(dto: UpdateAiSettingsRequest): Map<string, AiSettingValue> {
  const body = dto as unknown as Record<string, unknown>;
  const updates = new Map<string, AiSettingValue>();
  for (const { path } of AI_SETTING_FIELDS) {
    const [head, field] = path.split('.');
    const value = (body[head] as Record<string, unknown> | undefined)?.[field];
    if (value !== undefined) updates.set(path, value as AiSettingValue);
  }
  return updates;
}

/**
 * Những dòng cần ghi và ảnh chụp trước/sau cho nhật ký (chỉ trường đổi). Bí mật gửi lên luôn tính là đổi (không so
 * giá trị) và không bao giờ vào `before`/`after`.
 */
export function diffAiUpdate(rows: AiSettingRows, updates: Map<string, AiSettingValue>) {
  const changes: AiSettingChange[] = [];
  const before: Record<string, AuditJson> = {};
  const after: Record<string, AuditJson> = {};

  for (const { key, path, secret } of AI_SETTING_FIELDS) {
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
