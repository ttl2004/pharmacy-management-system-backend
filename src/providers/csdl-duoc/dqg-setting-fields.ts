/** Cấu hình liên thông CSDL Dược trong bảng `system_settings` (nhóm "dqg"). */
export const DQG_SETTING_GROUP = 'dqg';
/** `audit_logs.entityId` là uuid mà nhóm cấu hình không có id: dùng id cố định, đã có log thì không đổi. */
export const DQG_SETTING_AUDIT_ENTITY_ID = '00000000-0000-4000-8000-000000000002';

export const DQG_SYNC_CONCURRENCY_MIN = 1;
export const DQG_SYNC_CONCURRENCY_MAX = 10;
export const DQG_SYNC_RPS_MIN = 1;
export const DQG_SYNC_RPS_MAX = 50;
export const DQG_SOURCE_URL_MAX_LENGTH = 500;
export const DQG_SYNC_RETENTION_DAYS_MIN = 7;
export const DQG_SYNC_RETENTION_DAYS_MAX = 365;
export const DQG_SYNC_RETENTION_DAYS_DEFAULT = 30;

export const DQG_DEFAULT_SOURCE_URL = 'https://api-sandbox.csdlduoc.com.vn/v2';

export const DQG_SETTING_KEYS = {
  sourceUrl: 'dqg.source_url',
  syncConcurrency: 'dqg.sync_concurrency',
  syncRps: 'dqg.sync_rps',
  /** Số ngày giữ danh sách thuốc/đơn vị chi tiết của mỗi đợt đồng bộ. */
  syncHistoryRetentionDays: 'dqg.sync_history_retention_days',
  /** Chỉ đọc, tạm khoá không cho sửa qua web nên không nằm trong `DQG_SETTING_FIELDS`. */
  syncCronEnabled: 'dqg.sync_cron_enabled',
} as const;

export type DqgSettingField = {
  key: string;
  path: 'sourceUrl' | 'syncConcurrency' | 'syncRps' | 'syncHistoryRetentionDays';
};

export const DQG_SETTING_FIELDS: readonly DqgSettingField[] = [
  { key: DQG_SETTING_KEYS.sourceUrl, path: 'sourceUrl' },
  { key: DQG_SETTING_KEYS.syncConcurrency, path: 'syncConcurrency' },
  { key: DQG_SETTING_KEYS.syncRps, path: 'syncRps' },
  { key: DQG_SETTING_KEYS.syncHistoryRetentionDays, path: 'syncHistoryRetentionDays' },
];
