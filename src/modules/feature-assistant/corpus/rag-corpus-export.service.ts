import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaService } from 'src/common/databases/prisma.service';
import { jobActor } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { CORPUS_DOC_TYPES, type CorpusDocCounts } from './corpus-document.types';
import { countExpectedDocuments } from './corpus-expected-counts.query';
import type { CorpusExportReason, CorpusExportResult } from './corpus-export.types';
import { CorpusJsonlGzipWriter } from './corpus-jsonl-gzip-writer';
import { formatCorpusVersion } from './corpus-version';
import { streamCorpusDocuments } from './rag-corpus-document-stream';
import { RagCorpusStorage } from './rag-corpus-storage';

const TRANSACTION_TIMEOUT_MS = 30 * 60_000;
const ERROR_MAX_CHARS = 500;

/** Một lần export: đọc Postgres trong một transaction chỉ đọc, kiểm số đếm, ghi MinIO nếu nội dung đổi. */
@Injectable()
export class RagCorpusExportService {
  private readonly logger = new Logger(RagCorpusExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: RagCorpusStorage,
    private readonly audit: AuditLogService,
  ) {}

  /** Không bao giờ ném: kết quả lỗi nằm trong `status`. */
  async run(reasons: CorpusExportReason[], full: boolean): Promise<CorpusExportResult> {
    const startedAt = Date.now();
    const version = formatCorpusVersion(new Date(startedAt));
    const result = (patch: Partial<CorpusExportResult>): CorpusExportResult => ({
      status: 'failed',
      version,
      full,
      reasons,
      documentCount: null,
      error: null,
      finishedAt: new Date().toISOString(),
      ...patch,
    });
    if (!this.storage.isConfigured()) return result({ version: null, error: 'RAG_CORPUS_S3 chưa cấu hình' });

    const filePath = join(tmpdir(), `rag-corpus-${version}.jsonl.gz`);
    let writer: CorpusJsonlGzipWriter | null = null;
    try {
      const latest = await this.storage.getLatestExport();
      writer = new CorpusJsonlGzipWriter(filePath);
      const expected = await this.writeSnapshot(writer);
      const written = await writer.finish();
      assertCountsMatch(written.counts, expected);

      if (written.sha256 === latest?.sha256) {
        return result({ status: 'unchanged', version: latest.version, documentCount: written.documentCount });
      }
      const durationMs = Date.now() - startedAt;
      await this.storage.uploadExport(version, filePath, {
        format: 1,
        version,
        reasons,
        full,
        createdAt: new Date(startedAt).toISOString(),
        durationMs,
        expectedCounts: expected,
        writtenCounts: written.counts,
        documentCount: written.documentCount,
        sha256: written.sha256,
      });
      await this.record('RAG_CORPUS.EXPORTED', version, {
        version,
        reasons,
        full,
        documentCount: written.documentCount,
        countsByType: { ...written.counts },
        sha256: written.sha256,
        durationMs,
        changed: true,
      });
      this.logger.log(`Export corpus ${version}: ${written.documentCount} tài liệu, ${durationMs} ms`);
      return result({ status: 'exported', documentCount: written.documentCount });
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error).slice(0, ERROR_MAX_CHARS);
      this.logger.error(`Export corpus ${version} lỗi: ${message}`);
      await this.record('RAG_CORPUS.EXPORT_FAILED', version, { reasons, error: message });
      return result({ error: message });
    } finally {
      await writer?.abort().catch((error) => this.logger.warn(`Không xoá được file tạm: ${String(error)}`));
    }
  }

  private writeSnapshot(writer: CorpusJsonlGzipWriter): Promise<CorpusDocCounts> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const expected = await countExpectedDocuments(tx);
        for await (const doc of streamCorpusDocuments(tx)) await writer.write(doc);
        return expected;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: TRANSACTION_TIMEOUT_MS, maxWait: 10_000 },
    );
  }

  /** Nhật ký ghi ở transaction riêng; ghi hỏng thì chỉ log, không đổi kết quả export. */
  private async record(
    event: 'RAG_CORPUS.EXPORTED' | 'RAG_CORPUS.EXPORT_FAILED',
    version: string,
    metadata: Prisma.InputJsonObject,
  ): Promise<void> {
    try {
      await this.prisma.$transaction((tx) =>
        this.audit.record(tx, jobActor(), [
          {
            event,
            entityType: 'rag_corpus',
            entityId: randomUUID(),
            entityLabel: version,
            branchIds: [],
            metadata: metadata as never,
          },
        ]),
      );
    } catch (error) {
      this.logger.error(`Không ghi được nhật ký ${event}: ${String(error)}`);
    }
  }
}

function assertCountsMatch(written: CorpusDocCounts, expected: CorpusDocCounts): void {
  const wrong = CORPUS_DOC_TYPES.filter((type) => written[type] !== expected[type]);
  if (!wrong.length) return;
  const detail = wrong.map((type) => `${type}: ghi ${written[type]}, đếm ${expected[type]}`).join('; ');
  throw new Error(`Số tài liệu lệch: ${detail}`);
}
