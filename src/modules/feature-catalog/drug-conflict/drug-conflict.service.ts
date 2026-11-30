import { Injectable } from '@nestjs/common';
import { DrugConflictStatus, Prisma } from '@prisma/client';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import type { AuditEntry } from 'src/providers/audit-log/audit-log.types';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { findLatestDrugRun, RUNNING_STATUSES } from '../drug/drug-sync-run.service';
import { DRUG_FIELD_LABELS } from './drug-conflict.constants';
import { DrugConflictQuery } from './dtos/drug-conflict.query';
import { type ConflictChoice, ResolveDrugConflictsRequest } from './dtos/resolve-drug-conflicts.request';
import { DrugConflictRepository } from './repositories/drug-conflict.repository';

const NON_NULLABLE_FIELDS = new Set(['code', 'name', 'isPrescription', 'specialControlType']);
const DATE_FIELDS = new Set(['registeredAt', 'registrationExpiresAt']);

/** Đổi `sourceValue` (text) sang kiểu cột của `drugs`; `undefined` = không ghi được. */
function toColumnValue(field: string, value: string | null): string | number | boolean | Date | null | undefined {
  if (value === null) return NON_NULLABLE_FIELDS.has(field) ? undefined : null;
  if (field === 'isPrescription') {
    const text = value.trim().toLowerCase();
    if (['true', '1'].includes(text)) return true;
    if (['false', '0'].includes(text)) return false;
    return undefined;
  }
  if (field === 'specialControlType') {
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 && n <= 6 ? n : undefined;
  }
  if (DATE_FIELDS.has(field)) {
    const date = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
  return value;
}

@Injectable()
export class DrugConflictService {
  constructor(
    private readonly repository: DrugConflictRepository,
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  async list(query: DrugConflictQuery) {
    const where: Prisma.DrugFieldConflictWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.field) where.field = query.field;
    const search = query.search?.trim();
    if (search) {
      const contains = { contains: search, mode: 'insensitive' as const };
      where.drug = { OR: [{ name: contains }, { code: contains }, { registrationNumber: contains }] };
    }

    const { page, limit } = query;
    const { hits, total } = query.runId
      ? await this.repository.findRunPage(
          query.runId,
          { status: query.status, field: query.field, search },
          (page - 1) * limit,
          limit,
        )
      : await this.repository.findPage(where, (page - 1) * limit, limit);
    return {
      hits: hits.map((row) => ({
        isNew: (row as { runSnapshots?: { isNew: boolean }[] }).runSnapshots?.[0]?.isNew ?? null,
        id: row.id,
        drugId: row.drugId,
        drug: row.drug,
        field: row.field,
        fieldLabel: DRUG_FIELD_LABELS[row.field] ?? row.field,
        localValue: row.localValue,
        sourceValue: row.sourceValue,
        status: row.status,
        detectedAt: row.detectedAt,
        resolvedAt: row.resolvedAt,
        resolvedBy: row.resolvedBy,
      })),
      total,
      page,
      totalPages: Math.ceil(total / limit),
      limit,
    };
  }

  async count(): Promise<{ pending: number }> {
    return { pending: await this.repository.countPending() };
  }

  async resolve(dto: ResolveDrugConflictsRequest, actor: RequestActor): Promise<{ resolved: number }> {
    // Cùng id gửi nhiều lần: lấy lựa chọn đầu tiên.
    const choices = new Map<string, ConflictChoice>();
    for (const item of dto.items) if (!choices.has(item.id)) choices.set(item.id, item.choice);

    const ids = [...choices.keys()];
    const drugIds = await this.repository.findDrugIds(ids);
    if (!drugIds.length) return { resolved: 0 };
    const userId = actor.user.userId;

    return this.prisma.$transaction(async (tx) => {
      // Khoá thuốc trước khi đọc trạng thái: `drug-conflict:<id>` trùng khoá bước ghi conflict của đồng bộ,
      // `drug:<id>` tránh đụng sửa hàng hoá cùng thuốc.
      // Chặn đua với tạo đợt mới / tiếp tục đợt: chỉ duyệt khi đợt thuốc mới nhất không chạy và đúng là đợt đang xem.
      await lockAdvisoryKeys(tx, ['drug-sync-run:create']);
      const latest = await findLatestDrugRun(tx);
      if (latest && RUNNING_STATUSES.includes(latest.status)) {
        throw new ErrorException({
          code: ErrorCode.DRUG_CONFLICT_SYNC_RUNNING,
          message: 'Không thể xử lý xung đột khi đồng bộ đang diễn ra',
        });
      }
      if (!latest || dto.runId !== latest.id) {
        throw new ErrorException({
          code: ErrorCode.DRUG_CONFLICT_RUN_LOCKED,
          message: 'Chỉ xử lý xung đột ở đợt đồng bộ mới nhất',
        });
      }
      await lockAdvisoryKeys(tx, [...drugIds.map((id) => `drug-conflict:${id}`), ...drugIds.map((id) => `drug:${id}`)]);
      const rows = await this.repository.findPendingByIds(tx, ids, dto.runId);
      const now = new Date();
      const entries: AuditEntry[] = [];
      let resolved = 0;

      for (const row of rows) {
        const choice = choices.get(row.id)!;
        let status: DrugConflictStatus = DrugConflictStatus.KEPT_LOCAL;

        if (choice === 'TAKE_SOURCE') {
          const value = toColumnValue(row.field, row.sourceValue);
          if (value === undefined) continue; // Giá trị nguồn không ghi được vào cột này -> giữ PENDING.
          await this.repository.updateDrugColumn(tx, row.drugId, {
            [row.field]: value,
            updatedAt: now,
            updatedBy: userId,
          });
          if (row.field === 'isPrescription') {
            await this.repository.syncProductPrescription(tx, row.drugId, now, userId);
          } else if (row.field === 'specialControlType') {
            await this.repository.syncProductControlled(tx, row.drugId, now, userId);
          }
          status = DrugConflictStatus.TOOK_SOURCE;
        }

        await this.repository.markResolved(tx, row.id, status, now, userId);
        resolved += 1;
        entries.push({
          event: 'DRUG.CONFLICT_RESOLVED',
          entityType: 'drugs',
          entityId: row.drugId,
          entityLabel: row.drug.code,
          branchIds: [],
          searchTerms: [row.drug.code, row.drug.name, row.drug.registrationNumber ?? ''].filter(Boolean),
          before: { [row.field]: row.localValue, status: DrugConflictStatus.PENDING },
          after: { [row.field]: status === DrugConflictStatus.TOOK_SOURCE ? row.sourceValue : row.localValue, status },
          metadata: { conflictId: row.id, field: row.field, choice },
        });
      }

      await this.audit.record(tx, auditActorOf(actor), entries);
      return { resolved };
    });
  }
}
