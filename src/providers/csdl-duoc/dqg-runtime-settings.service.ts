import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/common/databases/prisma.service';
import {
  DQG_DEFAULT_SOURCE_URL,
  DQG_SETTING_GROUP,
  DQG_SETTING_KEYS,
  DQG_SYNC_CONCURRENCY_MAX,
  DQG_SYNC_CONCURRENCY_MIN,
  DQG_SYNC_RETENTION_DAYS_DEFAULT,
  DQG_SYNC_RETENTION_DAYS_MAX,
  DQG_SYNC_RETENTION_DAYS_MIN,
  DQG_SYNC_RPS_MAX,
  DQG_SYNC_RPS_MIN,
} from './dqg-setting-fields';

export interface DqgRuntimeSettings {
  /** Đã bỏ dấu `/` cuối. */
  sourceUrl: string;
  syncConcurrency: number;
  syncRps: number;
  /** Số ngày giữ danh sách chi tiết của mỗi đợt đồng bộ (7-365). */
  syncHistoryRetentionDays: number;
  /** Bật lịch tự động đồng bộ thuốc (mặc định false). */
  syncCronEnabled: boolean;
}

/** Cache ngắn: sửa trên web có hiệu lực sau tối đa chừng này (hoặc ngay sau PATCH nhờ `invalidate`). */
const CACHE_TTL_MS = 30_000;

/**
 * Giá trị chạy thực tế của cấu hình liên thông CSDL Dược: DB (`system_settings` nhóm "dqg") → mặc định cố định (sandbox, 3, 5, lịch tự động tắt). Giá trị DB thiếu
 * hoặc sai luật thì dùng mặc định, DB lỗi thì giữ giá trị cache gần nhất (nếu có) hoặc mặc định.
 */
@Injectable()
export class DqgRuntimeSettingsService {
  private cached: { value: DqgRuntimeSettings; expiresAt: number } | null = null;
  private loading: Promise<DqgRuntimeSettings> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<DqgRuntimeSettings> {
    if (this.cached && Date.now() < this.cached.expiresAt) return this.cached.value;
    this.loading ??= this.load().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /** Gọi sau khi sửa cấu hình để lần đọc kế tiếp lấy lại từ DB. */
  invalidate(): void {
    this.cached = null;
  }

  private builtInDefaults(): DqgRuntimeSettings {
    return {
      sourceUrl: DQG_DEFAULT_SOURCE_URL.replace(/\/+$/, ''),
      syncConcurrency: 3,
      syncRps: 5,
      syncHistoryRetentionDays: DQG_SYNC_RETENTION_DAYS_DEFAULT,
      syncCronEnabled: false,
    };
  }

  private async load(): Promise<DqgRuntimeSettings> {
    const fallback = this.builtInDefaults();
    let value = fallback;
    try {
      const rows = await this.prisma.systemSetting.findMany({
        where: { group: DQG_SETTING_GROUP },
        select: { key: true, value: true },
      });
      const byKey = new Map(rows.map((row) => [row.key, row.value]));
      const url = byKey.get(DQG_SETTING_KEYS.sourceUrl);
      const concurrency = byKey.get(DQG_SETTING_KEYS.syncConcurrency);
      const rps = byKey.get(DQG_SETTING_KEYS.syncRps);
      const retention = byKey.get(DQG_SETTING_KEYS.syncHistoryRetentionDays);
      const cronEnabled = byKey.get(DQG_SETTING_KEYS.syncCronEnabled);
      value = {
        sourceUrl:
          typeof url === 'string' && URL.canParse(url) && /^https?:$/.test(new URL(url).protocol)
            ? url.trim().replace(/\/+$/, '')
            : fallback.sourceUrl,
        syncConcurrency:
          typeof concurrency === 'number' &&
          Number.isInteger(concurrency) &&
          concurrency >= DQG_SYNC_CONCURRENCY_MIN &&
          concurrency <= DQG_SYNC_CONCURRENCY_MAX
            ? concurrency
            : fallback.syncConcurrency,
        syncRps: typeof rps === 'number' && rps >= DQG_SYNC_RPS_MIN && rps <= DQG_SYNC_RPS_MAX ? rps : fallback.syncRps,
        syncHistoryRetentionDays:
          typeof retention === 'number' &&
          Number.isInteger(retention) &&
          retention >= DQG_SYNC_RETENTION_DAYS_MIN &&
          retention <= DQG_SYNC_RETENTION_DAYS_MAX
            ? retention
            : fallback.syncHistoryRetentionDays,
        syncCronEnabled: cronEnabled === true,
      };
    } catch {
      if (this.cached) value = this.cached.value;
    }
    this.cached = { value, expiresAt: Date.now() + CACHE_TTL_MS };
    return value;
  }
}
