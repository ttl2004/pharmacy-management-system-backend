import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { LlmUnavailableError, chatJson } from 'src/providers/llm/llm-chat-client';
import { resolveBranchScope } from '../../feature-auth/permission/branch-scope';
import { AiSettingsService } from '../../feature-system-setting/ai-settings.service';
import { runCustomerTransaction } from '../core/customer-transaction';
import { CUSTOMER_AUDIT_ENTITY } from '../core/customer.constants';
import { assertCanViewHealth } from '../health-record/health-record-access';
import { buildSummaryInput } from './health-summary-input';
import { type HealthSummaryWithSources, attachSources, parseSummary } from './health-summary-parse';
import { buildSummaryMessages } from './health-summary-prompt';

export type HealthSummaryUnavailableReason = 'DISABLED' | 'NOT_CONFIGURED' | 'FAILED';

/** Kết quả trả cho FE. Lỗi của AI luôn là `UNAVAILABLE` (HTTP 200), không bao giờ là 5xx. */
export type HealthSummaryResult =
  | { status: 'READY'; summary: HealthSummaryWithSources; generatedAt: string }
  | { status: 'EMPTY' }
  | { status: 'UNAVAILABLE'; reason: HealthSummaryUnavailableReason };

type BuiltInput = Awaited<ReturnType<typeof buildSummaryInput>>;

/** Chỉ lấy thông tin an toàn để log: message của `LlmUnavailableError` đã được che, lỗi khác chỉ lấy tên lớp. */
const describeError = (e: unknown): string =>
  e instanceof LlmUnavailableError ? e.message : e instanceof Error ? e.name : 'unknown';

/**
 * Tóm tắt sức khỏe khách bằng AI, cache theo khách (`customer_health_summaries`).
 *
 * Quyền riêng tư: chỉ nội dung sức khỏe (nhãn, nội dung, ngày) được gửi ra LLM; không có định danh. Prompt, phản hồi,
 * nội dung bệnh sử và API key không bao giờ vào log hay nhật ký.
 *
 * Đồng thời: gọi LLM nằm NGOÀI transaction (có thể mất hàng chục giây). Hai yêu cầu cùng lúc cho cùng một khách và
 * cùng dữ liệu nguồn dùng chung một lời gọi đang chạy (`inflight`, trong một tiến trình). Nhiều tiến trình vẫn có thể
 * tính trùng, chấp nhận vì upsert theo khoá `customerId` nên kết quả cuối vẫn nhất quán.
 */
@Injectable()
export class HealthSummaryService {
  private readonly logger = new Logger(HealthSummaryService.name);
  private readonly inflight = new Map<string, Promise<HealthSummaryResult>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly aiSettings: AiSettingsService,
  ) {}

  async get(customerId: string, actor: RequestActor, lookupPhone?: string): Promise<HealthSummaryResult> {
    const scope = resolveBranchScope(actor.user);

    // Bước 1-3 trong một transaction ngắn: kiểm quyền xem, gom dữ liệu, đọc cache, ghi nhật ký xem.
    const { built, hit } = await runCustomerTransaction(this.prisma, async (tx) => {
      const { via } = await assertCanViewHealth(tx, actor, customerId, lookupPhone);
      const built = await buildSummaryInput(tx, customerId);
      const cache = await tx.customerHealthSummary.findUnique({ where: { customerId } });
      const isEmpty = built.input.records.length === 0 && built.input.purchases.length === 0;
      const hit = !isEmpty && cache?.sourceHash === built.sourceHash ? cache : null;
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'HEALTH_RECORD.VIEWED',
          // entityId là id khách nên entityType là bảng khách. Không ghi nội dung tóm tắt.
          entityType: CUSTOMER_AUDIT_ENTITY.CUSTOMER,
          entityId: customerId,
          branchIds: scope.kind === 'BRANCH' ? [scope.branchId] : [],
          metadata: { via, surface: 'AI_SUMMARY', cached: hit !== null },
        },
      ]);
      return { built, hit };
    });

    if (built.input.records.length === 0 && built.input.purchases.length === 0) return { status: 'EMPTY' };
    if (hit) {
      return {
        status: 'READY',
        summary: hit.content as unknown as HealthSummaryWithSources,
        generatedAt: hit.generatedAt.toISOString(),
      };
    }

    const key = `${customerId}:${built.sourceHash}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const task = this.generate(customerId, built).finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }

  /** Bước 4-5: kiểm cấu hình, gọi LLM, kiểm đầu ra, lưu cache. Không ném lỗi: mọi sự cố thành `UNAVAILABLE`. */
  private async generate(customerId: string, built: BuiltInput): Promise<HealthSummaryResult> {
    try {
      const cfg = await this.aiSettings.getSummaryConfig();
      if (!cfg.enabled) return { status: 'UNAVAILABLE', reason: 'DISABLED' };
      if (!cfg.apiKey || !cfg.baseUrl || !cfg.model) return { status: 'UNAVAILABLE', reason: 'NOT_CONFIGURED' };

      const raw = await chatJson(cfg, buildSummaryMessages(built.input));
      const parsed = parseSummary(raw, built.refIndex);
      if (!parsed) {
        this.logger.warn('Tóm tắt AI: đầu ra sai cấu trúc hoặc không có ý hợp lệ');
        return { status: 'UNAVAILABLE', reason: 'FAILED' };
      }
      const summary = attachSources(parsed, built.refIndex);
      const generatedAt = new Date();
      await this.saveCache(customerId, built.sourceHash, cfg.model, summary, generatedAt);
      return { status: 'READY', summary, generatedAt: generatedAt.toISOString() };
    } catch (e) {
      if (e instanceof ErrorException && e.errorCode === ErrorCode.SYSTEM_SETTINGS_NOT_SEEDED) {
        return { status: 'UNAVAILABLE', reason: 'NOT_CONFIGURED' };
      }
      this.logger.warn(`Tóm tắt AI thất bại: ${describeError(e)}`);
      return { status: 'UNAVAILABLE', reason: 'FAILED' };
    }
  }

  /** Lưu cache; lỗi ghi cache không làm mất kết quả vừa tạo (lần sau chỉ phải tạo lại). */
  private async saveCache(
    customerId: string,
    sourceHash: string,
    model: string,
    summary: HealthSummaryWithSources,
    generatedAt: Date,
  ): Promise<void> {
    const content = summary as unknown as Prisma.InputJsonValue;
    const data = { content, sourceHash, model: model.slice(0, 100), generatedAt };
    try {
      await this.prisma.customerHealthSummary.upsert({
        where: { customerId },
        create: { customerId, ...data },
        update: data,
      });
    } catch (e) {
      this.logger.warn(`Không lưu được cache tóm tắt: ${describeError(e)}`);
    }
  }
}
