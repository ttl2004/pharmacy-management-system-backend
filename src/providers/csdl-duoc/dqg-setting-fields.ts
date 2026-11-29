/** Cấu hình liên thông CSDL Dược trong bảng `system_settings` (nhóm "dqg"). */
export const DQG_SETTING_GROUP = 'dqg';

export const DQG_SYNC_CONCURRENCY_MIN = 1;
export const DQG_SYNC_CONCURRENCY_MAX = 10;
export const DQG_SYNC_RPS_MIN = 1;
export const DQG_SYNC_RPS_MAX = 50;
export const DQG_SOURCE_URL_MAX_LENGTH = 500;

export const DQG_DEFAULT_SOURCE_URL = 'https://api-sandbox.csdlduoc.com.vn/v2';

export const DQG_SETTING_KEYS = {
  sourceUrl: 'dqg.source_url',
  syncConcurrency: 'dqg.sync_concurrency',
  syncRps: 'dqg.sync_rps',
  /** Chỉ đọc, tạm khoá không cho sửa qua web nên không nằm trong `DQG_SETTING_FIELDS`. */
  syncCronEnabled: 'dqg.sync_cron_enabled',
} as const;

export type DqgSettingField = { key: string; path: 'sourceUrl' | 'syncConcurrency' | 'syncRps' };

export const DQG_SETTING_FIELDS: readonly DqgSettingField[] = [
  { key: DQG_SETTING_KEYS.sourceUrl, path: 'sourceUrl' },
  { key: DQG_SETTING_KEYS.syncConcurrency, path: 'syncConcurrency' },
  { key: DQG_SETTING_KEYS.syncRps, path: 'syncRps' },
];
