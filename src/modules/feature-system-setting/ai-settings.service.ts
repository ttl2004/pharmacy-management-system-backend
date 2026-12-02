import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { AI_SETTING_AUDIT_ENTITY_ID, AI_SETTING_FIELDS, AI_SETTING_GROUP } from './ai-setting-fields';
import {
  diffAiUpdate,
  flattenAiUpdate,
  toAiSettingsResponse,
  toAiSummaryConfig,
  type AiSettingChange,
  type AiSettingRows,
  type AiSettingValue,
  type AiSummaryConfig,
} from './ai-settings.mapper';
import type { AiSettingsResponse } from './dtos/ai-settings.response';
import type { UpdateAiSettingsRequest } from './dtos/update-ai-settings.request';

/** Mỗi câu lệnh ~100 ms qua pooler, một lần lưu tối đa 5 câu: nới hơn mặc định 5 s như cấu hình OCR. */
const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;

/**
 * Đọc và sửa cấu hình AI trong `system_settings`. Chỉ cập nhật dòng đã seed, không tạo dòng mới.
 * Service tóm tắt sức khỏe khách hàng gọi `getSummaryConfig()` để lấy cấu hình (kèm API key) dùng nội bộ.
 */
@Injectable()
export class AiSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  async get(): Promise<AiSettingsResponse> {
    return toAiSettingsResponse(await this.readRows(this.prisma));
  }

  /** Cấu hình tóm tắt, có API key thật: chỉ dùng nội bộ, không bao giờ trả ra API hay ghi log. */
  async getSummaryConfig(): Promise<AiSummaryConfig> {
    return toAiSummaryConfig(await this.readRows(this.prisma));
  }

  async update(dto: UpdateAiSettingsRequest, actor: RequestActor): Promise<AiSettingsResponse> {
    const updates = flattenAiUpdate(dto);
    return this.prisma.$transaction(async (tx) => {
      const rows = await this.readRows(tx);
      this.assertBaseUrlChangeHasApiKey(rows, updates);

      const { changes, before, after } = diffAiUpdate(rows, updates);
      if (!changes.length) return toAiSettingsResponse(rows);

      for (const change of changes) {
        await this.write(tx, change);
        rows.set(change.key, change.value);
      }
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'SYSTEM_SETTING.UPDATED',
          entityType: 'system_setting',
          entityId: AI_SETTING_AUDIT_ENTITY_ID,
          entityLabel: 'Cấu hình AI tóm tắt',
          branchIds: [],
          before: Object.keys(before).length ? before : null,
          after,
        },
      ]);
      return toAiSettingsResponse(rows);
    }, TX_OPTIONS);
  }

  private async readRows(db: Prisma.TransactionClient): Promise<AiSettingRows> {
    const found = await db.systemSetting.findMany({
      where: { group: AI_SETTING_GROUP },
      select: { key: true, value: true },
    });
    const rows: AiSettingRows = new Map(found.map((row) => [row.key, row.value]));
    if (AI_SETTING_FIELDS.some(({ key }) => !rows.has(key))) {
      throw new ErrorException({
        code: ErrorCode.SYSTEM_SETTINGS_NOT_SEEDED,
        message: 'Chưa có cấu hình AI, cần chạy seed:system-settings',
      });
    }
    return rows;
  }

  /**
   * Backend gửi API key tới `base_url`. Đổi URL mà giữ key cũ thì người có quyền sửa có thể trỏ về máy chủ của họ
   * để lấy key, nên đổi URL bắt buộc nhập lại key.
   */
  private assertBaseUrlChangeHasApiKey(rows: AiSettingRows, updates: Map<string, AiSettingValue>): void {
    const next = updates.get('summary.baseUrl');
    if (next === undefined || updates.has('summary.apiKey')) return;
    const current = rows.get('ai.summary.base_url');
    if (typeof current === 'string' && current.trim() === next) return;
    throw new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message: 'Đổi URL API thì phải nhập lại API key' });
  }

  private async write(tx: Prisma.TransactionClient, { key, value, secret }: AiSettingChange): Promise<void> {
    try {
      await tx.systemSetting.update({ where: { key }, data: { value } });
    } catch (error) {
      if (!secret) throw error;
      // Lỗi Prisma/Postgres có thể chép nguyên giá trị vào message rồi ra log 5xx: bỏ message gốc, chỉ giữ tên key.
      throw new Error(`Không lưu được ${key} (${error instanceof Error ? error.name : 'lỗi không rõ'})`);
    }
  }
}
