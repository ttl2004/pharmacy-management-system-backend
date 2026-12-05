import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { RagServiceClient } from '../rag-service.client';
import { CorpusExportTrigger } from './corpus-export-trigger.service';

const RECENT_RUNS = 10;

/** Dữ liệu cho khối "Kiến thức chatbot": lịch sử export từ nhật ký, kết quả index từ RAG. */
@Injectable()
export class RagCorpusStatusService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly trigger: CorpusExportTrigger,
    private readonly rag: RagServiceClient,
  ) {}

  async requestRebuild(actor: RequestActor, full: boolean) {
    await this.prisma.$transaction((tx) =>
      this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'RAG_CORPUS.REBUILD_REQUESTED',
          entityType: 'rag_corpus',
          entityId: randomUUID(),
          entityLabel: 'Cập nhật kiến thức chatbot',
          branchIds: [],
          metadata: { full },
        },
      ]),
    );
    this.trigger.request('manual', { full });
    return { accepted: true, state: this.trigger.getState() };
  }

  async status() {
    const [rows, rag] = await Promise.all([
      this.prisma.auditLog.findMany({
        where: { event: { in: ['RAG_CORPUS.EXPORTED', 'RAG_CORPUS.EXPORT_FAILED'] } },
        orderBy: { createdAt: 'desc' },
        take: RECENT_RUNS,
        select: { createdAt: true, event: true, entityLabel: true, metadata: true },
      }),
      this.rag.getReindexStatus(),
    ]);
    const recentRuns = rows.map((row) => {
      const meta = (row.metadata ?? {}) as { reasons?: string[]; documentCount?: number; error?: string };
      return {
        at: row.createdAt.toISOString(),
        event: row.event,
        version: row.entityLabel,
        reasons: meta.reasons ?? [],
        documentCount: meta.documentCount ?? null,
        error: meta.error ?? null,
      };
    });
    return { export: { ...this.trigger.getState(), recentRuns }, rag };
  }
}
