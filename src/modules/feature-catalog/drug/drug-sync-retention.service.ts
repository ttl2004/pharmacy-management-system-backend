import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from 'src/common/databases/prisma.service';
import { DqgRuntimeSettingsService } from 'src/providers/csdl-duoc/dqg-runtime-settings.service';
import { findLatestDrugRun } from './drug-sync-run.service';

const DAY_MS = 86_400_000;
const DELETE_CHUNK = 5000;

/**
 * Dọn danh sách chi tiết (thuốc/đơn vị và xung đột chốt) của các đợt đã kết thúc quá `dqg.sync_history_retention_days`
 * ngày. Không bao giờ dọn đợt thuốc mới nhất và các đợt con của nó; không xoá dòng lịch sử, con số hay `drug_field_conflicts`.
 */
@Injectable()
export class DrugSyncRetentionService {
  private readonly logger = new Logger(DrugSyncRetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dqgSettings: DqgRuntimeSettingsService,
  ) {}

  /** Mỗi ngày 03:30 giờ VN. */
  @Cron('0 30 3 * * *', { timeZone: 'Asia/Ho_Chi_Minh' })
  async scheduled(): Promise<void> {
    try {
      const result = await this.purgeExpired();
      this.logger.log(`Dọn lịch sử đồng bộ: ${result.items} dòng chi tiết, ${result.conflicts} dòng xung đột chốt`);
    } catch (error) {
      this.logger.error('Dọn lịch sử đồng bộ lỗi', error as Error);
    }
  }

  async purgeExpired(now = new Date()): Promise<{ items: number; conflicts: number }> {
    const { syncHistoryRetentionDays } = await this.dqgSettings.get();
    const cutoff = new Date(now.getTime() - syncHistoryRetentionDays * DAY_MS);
    const latestId = (await findLatestDrugRun(this.prisma))?.id ?? null;

    const expired = await this.prisma.drugSyncRun.findMany({
      where: {
        status: { in: ['SUCCEEDED', 'FAILED', 'CANCELLED'] },
        finishedAt: { lt: cutoff },
        // Chừa đợt thuốc mới nhất và các đợt con của nó (đơn vị tính).
        ...(latestId ? { id: { not: latestId }, OR: [{ parentRunId: null }, { parentRunId: { not: latestId } }] } : {}),
      },
      select: { id: true },
    });
    const ids = expired.map((r) => r.id);
    let items = 0;
    let conflicts = 0;
    if (ids.length) {
      for (;;) {
        const deleted = await this.prisma.$executeRaw`
          DELETE FROM "drug_sync_run_items" WHERE "id" IN (
            SELECT "id" FROM "drug_sync_run_items" WHERE "runId" = ANY(${ids}::uuid[]) LIMIT ${DELETE_CHUNK})`;
        items += deleted;
        if (deleted < DELETE_CHUNK) break;
      }
      conflicts = (await this.prisma.drugSyncRunConflict.deleteMany({ where: { runId: { in: ids } } })).count;
    }
    // Bảng tạm còn sót của run đã kết thúc (an toàn).
    await this.prisma.drugSyncItem.deleteMany({
      where: { run: { status: { in: ['SUCCEEDED', 'FAILED', 'CANCELLED'] } } },
    });
    return { items, conflicts };
  }
}
