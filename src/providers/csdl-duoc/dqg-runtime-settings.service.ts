import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/common/databases/prisma.service';
import {
  DQG_DEFAULT_SOURCE_URL,
  DQG_SETTING_GROUP,
  DQG_SETTING_KEYS,
  DQG_SYNC_CONCURRENCY_MAX,
  DQG_SYNC_CONCURRENCY_MIN,
  DQG_SYNC_RPS_MAX,
  DQG_SYNC_RPS_MIN,
} from './dqg-setting-fields';

export interface DqgRuntimeSettings {
  /** Đã bỏ dấu `/` cuối. */
  sourceUrl: string;
  syncConcurrency: number;
  syncRps: number;
}

/** Cache ngắn: sửa trên web có hiệu lực sau tối đa chừng này (hoặc ngay sau PATCH nhờ `invalidate`). */
const CACHE_TTL_MS = 30_000;

/**
 * Giá trị chạy thực tế của cấu hình liên thông CSDL Dược: DB (`system_settings` nhóm "dqg") → env. Giá trị DB thiếu
 * hoặc sai luật thì dùng env, DB lỗi thì giữ giá trị cache gần nhất (nếu có) hoặc env.
 */
@Injectable()
export class DqgRuntimeSettingsService {
  private cached: { value: DqgRuntimeSettings; expiresAt: number } | null = null;
  private loading: Promise<DqgRuntimeSettings> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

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

  private envDefaults(): DqgRuntimeSettings {
    return {
      sourceUrl: (this.config.get<string>('DRUG_SOURCE_URL') ?? DQG_DEFAULT_SOURCE_URL).replace(/\/+$/, ''),
      syncConcurrency: this.config.get<number>('DRUG_SYNC_CONCURRENCY') ?? 3,
      syncRps: this.config.get<number>('DRUG_SYNC_RPS') ?? 5,
    };
  }

  private async load(): Promise<DqgRuntimeSettings> {
    const fallback = this.envDefaults();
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
      };
    } catch {
      if (this.cached) value = this.cached.value;
    }
    this.cached = { value, expiresAt: Date.now() + CACHE_TTL_MS };
    return value;
  }
}
