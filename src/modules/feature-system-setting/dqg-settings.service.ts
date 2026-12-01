import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { DqgRuntimeSettingsService } from 'src/providers/csdl-duoc/dqg-runtime-settings.service';
import {
  DQG_SETTING_AUDIT_ENTITY_ID, DQG_SETTING_FIELDS, DQG_SETTING_GROUP,
} from 'src/providers/csdl-duoc/dqg-setting-fields';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import type { AuditJson } from 'src/providers/audit-log/audit-log.types';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import type { DqgSettingsResponse } from './dtos/dqg-settings.response';
import type { UpdateDqgSettingsRequest } from './dtos/update-dqg-settings.request';

const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;

type Rows = Map<string, Prisma.JsonValue>;

/** Đọc và sửa cấu hình liên thông CSDL Dược (`system_settings` nhóm "dqg"). Chỉ cập nhật dòng đã seed. */
@Injectable()
export class DqgSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly config: ConfigService,
    private readonly runtime: DqgRuntimeSettingsService,
  ) {}

  async get(): Promise<DqgSettingsResponse> {
    return this.toResponse(await this.readRows(this.prisma));
  }

  async update(dto: UpdateDqgSettingsRequest, actor: RequestActor): Promise<DqgSettingsResponse> {
    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await this.readRows(tx);
      const changes: { key: string; value: string | number }[] = [];
      const before: Record<string, AuditJson> = {};
      const after: Record<string, AuditJson> = {};

      for (const { key, path } of DQG_SETTING_FIELDS) {
        const value = dto[path];
        if (value === undefined) continue;
        const current = rows.get(key) ?? null;
        if (current === value) continue;
        before[path] = current as AuditJson;
        after[path] = value;
        changes.push({ key, value });
      }
      if (!changes.length) return this.toResponse(rows);

      for (const change of changes) {
        await tx.systemSetting.update({ where: { key: change.key }, data: { value: change.value } });
        rows.set(change.key, change.value);
      }
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'SYSTEM_SETTING.UPDATED',
          entityType: 'system_setting',
          entityId: DQG_SETTING_AUDIT_ENTITY_ID,
          entityLabel: 'Cấu hình liên thông CSDL Dược',
          branchIds: [],
          before,
          after,
        },
      ]);
      return this.toResponse(rows);
    }, TX_OPTIONS);
    this.runtime.invalidate();
    return result;
  }

  private toResponse(rows: Rows): DqgSettingsResponse {
    const read = <T extends string | number>(key: string): T | null => {
      const value = rows.get(key);
      return typeof value === 'string' || typeof value === 'number' ? (value as T) : null;
    };
    return {
      sourceUrl: read<string>('dqg.source_url'),
      syncConcurrency: read<number>('dqg.sync_concurrency'),
      syncRps: read<number>('dqg.sync_rps'),
      syncHistoryRetentionDays: read<number>('dqg.sync_history_retention_days'),
      syncCronEnabled: rows.get('dqg.sync_cron_enabled') === true,
      secretKeyConfigured: this.isSecretKeyConfigured(),
    };
  }

  /** Cùng luật với `env.validation.ts` / `DqgCryptoService`: 32 byte, base64 hoặc hex. */
  private isSecretKeyConfigured(): boolean {
    const v = this.config.get<string>('DQG_SECRET_KEY');
    if (!v) return false;
    if (/^[0-9a-fA-F]{64}$/.test(v)) return true;
    return /^[A-Za-z0-9+/]+={0,2}$/.test(v) && Buffer.from(v, 'base64').length === 32;
  }

  private async readRows(db: Prisma.TransactionClient): Promise<Rows> {
    const found = await db.systemSetting.findMany({
      where: { group: DQG_SETTING_GROUP },
      select: { key: true, value: true },
    });
    const rows: Rows = new Map(found.map((row) => [row.key, row.value]));
    if (DQG_SETTING_FIELDS.some(({ key }) => !rows.has(key))) {
      throw new ErrorException({
        code: ErrorCode.SYSTEM_SETTINGS_NOT_SEEDED,
        message: 'Chưa có cấu hình liên thông CSDL Dược, cần chạy seed:system-settings',
      });
    }
    return rows;
  }
}
