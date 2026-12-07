import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { FastifyRequest } from 'fastify';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { CatalogTransactions } from '../catalog-transactions';
import { leafletImportRejected } from './leaflet-import-types';
import {
  normalizeLeafletText,
  TEXT_IMPORT_BATCH_SIZE,
  type LeafletTextImportItemResponse,
  type LeafletTextImportResponse,
} from './leaflet-text-import-types';
import { matchLeafletTextImportDrugs, type MatchedLeafletTextRow } from './match-leaflet-text-import-drugs';
import { parseLeafletTextCsv } from './parse-leaflet-text-csv';
import { readLeafletTextImportFile } from './read-leaflet-text-import-file';
import { splitLeafletTextZip } from './split-leaflet-text-zip';

/** Nhập hàng loạt text HDSD: mỗi dòng khớp đúng 1 thuốc (theo số đăng ký) thành 1 version đã gắn thuốc, không qua bản nháp. */
@Injectable()
export class LeafletTextImportService {
  private readonly logger = new Logger(LeafletTextImportService.name);
  /** Người dùng đang có lần nhập chạy (trong bộ nhớ, một tiến trình): mỗi người chỉ 1 lần cùng lúc. */
  private readonly running = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly transactions: CatalogTransactions,
    private readonly audit: AuditLogService,
  ) {}

  /** `dryRun`: làm đủ phân tích và khớp thuốc nhưng không ghi gì; dòng sẽ tạo báo CREATED. */
  async import(request: FastifyRequest, actor: RequestActor, dryRun: boolean): Promise<LeafletTextImportResponse> {
    const userId = actor.user.userId;
    if (this.running.has(userId)) throw leafletImportRejected('Bạn đang có một lần nhập text HDSD chưa xong, hãy chờ nó hoàn tất');
    this.running.add(userId);
    try {
      const file = await readLeafletTextImportFile(request);
      const rows = file.kind === 'ZIP' ? splitLeafletTextZip(file.buffer, file.filename) : parseLeafletTextCsv(file.buffer, file.filename);
      if (!rows.length) throw leafletImportRejected('File không có dòng nào để nhập');

      const matched = await matchLeafletTextImportDrugs(this.prisma, rows);
      const items = new Map<MatchedLeafletTextRow, LeafletTextImportItemResponse>();
      for (const row of matched) items.set(row, toItem(row, null));

      const toCreate = matched.filter((row) => row.status === null);
      for (const row of toCreate) items.set(row, toItem(row, null, 'CREATED'));
      if (!dryRun) {
        for (let i = 0; i < toCreate.length; i += TEXT_IMPORT_BATCH_SIZE) {
          await this.writeBatch(toCreate.slice(i, i + TEXT_IMPORT_BATCH_SIZE), actor, items);
        }
      }
      return summarize(dryRun, matched.map((row) => items.get(row) as LeafletTextImportItemResponse));
    } finally {
      this.running.delete(userId);
    }
  }

  /** Một lô = một transaction. Lỗi bất ngờ: cả lô FAILED, các lô sau vẫn chạy. */
  private async writeBatch(
    batch: MatchedLeafletTextRow[],
    actor: RequestActor,
    items: Map<MatchedLeafletTextRow, LeafletTextImportItemResponse>,
  ): Promise<void> {
    try {
      const results = await this.transactions.write([], (tx) => this.createVersions(tx, batch, actor));
      for (const { row, versionId } of results) {
        items.set(
          row,
          versionId ? toItem(row, versionId, 'CREATED') : toItem(row, null, 'UNCHANGED', 'Nội dung không đổi so với version mới nhất'),
        );
      }
    } catch (error) {
      const message = error instanceof ErrorException ? error.message : 'Không ghi được lô này';
      if (!(error instanceof ErrorException)) {
        this.logger.error('Nhập text HDSD hàng loạt: lỗi ghi lô', error instanceof Error ? error.stack : String(error));
      }
      for (const row of batch) items.set(row, toItem(row, null, 'FAILED', message));
    }
  }

  /**
   * Cả lô trong ~5 lượt DB (không phải ~4 lượt mỗi dòng) để vừa timeout transaction 15 s của `CatalogTransactions`.
   * Trả `versionId = null` cho dòng mà text đã bằng version mới nhất (kiểm lại trong transaction, sau khi giữ khoá).
   */
  private async createVersions(tx: Prisma.TransactionClient, batch: MatchedLeafletTextRow[], actor: RequestActor) {
    const drugIds = batch.map((row) => row.drugId as string);
    // Cùng khoá với `attachInTx`: gắn đồng thời cho một thuốc chạy nối tiếp nên không trùng số version. Khoá cả lô một
    // lần (theo thứ tự cố định của `lockAdvisoryKeys`) nên hai lần nhập chồng nhau không deadlock.
    await lockAdvisoryKeys(tx, drugIds.map((id) => `drug:${id}`));
    const maxima = await tx.drugLeafletVersion.groupBy({
      by: ['drugId'],
      where: { drugId: { in: drugIds }, version: { not: null } },
      _max: { version: true },
    });
    const latestNumber = new Map(maxima.map((m) => [m.drugId as string, m._max.version as number]));
    const latestRows = await tx.drugLeafletVersion.findMany({
      where: { OR: maxima.map((m) => ({ drugId: m.drugId as string, version: m._max.version as number })) },
      select: { drugId: true, approvedText: true },
    });
    const latestText = new Map(latestRows.map((v) => [v.drugId as string, v.approvedText]));

    const results: { row: MatchedLeafletTextRow; versionId: string | null }[] = [];
    const toCreate = batch.filter((row) => {
      const previous = latestText.get(row.drugId as string);
      const unchanged = previous !== undefined && normalizeLeafletText(previous) === row.rawText;
      if (unchanged) results.push({ row, versionId: null });
      return !unchanged;
    });
    if (!toCreate.length) return results;

    const now = new Date();
    const userId = actor.user.userId;
    const created = await tx.drugLeafletVersion.createManyAndReturn({
      data: toCreate.map((row) => ({
        drugId: row.drugId as string,
        version: (latestNumber.get(row.drugId as string) ?? 0) + 1,
        fileKind: 'TEXT' as const,
        method: 'IMPORTED_TEXT' as const,
        files: [],
        machineText: row.machineText ?? row.rawText,
        rawText: row.rawText,
        approvedText: row.rawText,
        importSource: row.source.slice(0, 500),
        approvedBy: userId,
        approvedAt: now,
        attachedBy: userId,
        attachedAt: now,
      })),
      select: { id: true, drugId: true, version: true },
    });
    const byDrug = new Map(created.map((v) => [v.drugId as string, v]));
    await this.audit.record(
      tx,
      auditActorOf(actor),
      toCreate.map((row) => {
        const version = byDrug.get(row.drugId as string) as { id: string; version: number | null };
        return {
          event: 'DRUG_LEAFLET.TEXT_IMPORTED' as const,
          entityType: 'drugs',
          entityId: row.drugId as string,
          entityLabel: row.drugCode as string,
          branchIds: [],
          after: { versionId: version.id, version: version.version, importSource: row.source.slice(0, 500) },
        };
      }),
    );
    for (const row of toCreate) results.push({ row, versionId: (byDrug.get(row.drugId as string) as { id: string }).id });
    return results;
  }
}

function toItem(
  row: MatchedLeafletTextRow,
  versionId: string | null,
  status?: LeafletTextImportItemResponse['status'],
  message?: string,
): LeafletTextImportItemResponse {
  return {
    source: row.source,
    registrationNumber: row.registrationNumber,
    name: row.name,
    status: status ?? (row.status as LeafletTextImportItemResponse['status']),
    drugId: row.drugId,
    drugCode: row.drugCode,
    versionId,
    message: message ?? row.message,
  };
}

function summarize(dryRun: boolean, items: LeafletTextImportItemResponse[]): LeafletTextImportResponse {
  const count = (status: LeafletTextImportItemResponse['status']) => items.filter((item) => item.status === status).length;
  return {
    dryRun,
    total: items.length,
    created: count('CREATED'),
    unchanged: count('UNCHANGED'),
    notFound: count('NOT_FOUND'),
    ambiguous: count('AMBIGUOUS'),
    invalid: count('INVALID'),
    duplicate: count('DUPLICATE_IN_FILE'),
    skipped: count('SKIPPED'),
    failed: count('FAILED'),
    items,
  };
}
