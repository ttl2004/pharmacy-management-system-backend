import { Injectable } from '@nestjs/common';
import { DrugSyncRun, DrugSyncStatus, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { CreateDrugSyncRequest, DrugSyncRunsQuery } from './dtos/drug-sync.request';

/** Run chưa kết thúc: chặn tạo run mới (1608). */
export const ACTIVE_STATUSES: DrugSyncStatus[] = ['QUEUED', 'FETCHING', 'APPLYING'];

/** `DrugSyncRun` theo hợp đồng API: bỏ cột nội bộ, `warnings` là mảng chuỗi. */
export type DrugSyncRunView = Omit<DrugSyncRun, 'warnings' | 'heartbeatAt'> & { warnings: string[] };

export function toRunView(run: DrugSyncRun): DrugSyncRunView {
  const view: Partial<DrugSyncRun> = { ...run };
  delete view.heartbeatAt;
  return {
    ...(view as Omit<DrugSyncRunView, 'warnings'>),
    warnings: Array.isArray(run.warnings) ? run.warnings.map(String) : [],
  };
}

/** Tạo / xem / huỷ run đồng bộ. Việc chạy do `DrugSyncWorker` nhặt run QUEUED. */
@Injectable()
export class DrugSyncRunService {
  constructor(private readonly prisma: PrismaService) {}

  /** Tạo run QUEUED. Khoá advisory để hai request đồng thời không cùng tạo; đang có run chưa kết thúc → 1608. */
  async create(dto: CreateDrugSyncRequest, createdBy: string | null): Promise<{ runId: string }> {
    const run = await this.prisma.$transaction(async (tx) => {
      await lockAdvisoryKeys(tx, ['drug-sync-run:create']);
      const active = await tx.drugSyncRun.count({ where: { status: { in: ACTIVE_STATUSES } } });
      if (active > 0) {
        throw new ErrorException({
          code: ErrorCode.DRUG_SYNC_IN_PROGRESS,
          message: 'Đang có một lần đồng bộ CSDL Dược chạy, đợi xong hoặc huỷ trước khi tạo lần mới',
        });
      }
      // Dọn staging còn sót của mọi run đã kết thúc.
      await tx.drugSyncItem.deleteMany({
        where: { run: { status: { in: ['SUCCEEDED', 'FAILED', 'CANCELLED'] } } },
      });
      return tx.drugSyncRun.create({
        data: {
          kind: dto.kind,
          force: dto.force ?? false,
          limit: dto.kind === 'UNITS' ? null : (dto.limit ?? null),
          createdBy,
        },
        select: { id: true },
      });
    });
    return { runId: run.id };
  }

  async list(query: DrugSyncRunsQuery) {
    const [rows, total] = await Promise.all([
      this.prisma.drugSyncRun.findMany({
        orderBy: { createdAt: 'desc' },
        take: query.limit,
        skip: (query.page - 1) * query.limit,
      }),
      this.prisma.drugSyncRun.count(),
    ]);
    return {
      hits: rows.map(toRunView),
      total,
      page: query.page,
      totalPages: Math.ceil(total / query.limit),
      limit: query.limit,
    };
  }

  /** Run đang chạy (mới nhất), không có thì null. */
  async current(): Promise<DrugSyncRunView | null> {
    const run = await this.prisma.drugSyncRun.findFirst({
      where: { status: { in: ACTIVE_STATUSES } },
      orderBy: { createdAt: 'desc' },
    });
    return run ? toRunView(run) : null;
  }

  async get(id: string): Promise<DrugSyncRunView> {
    const run = await this.prisma.drugSyncRun.findUnique({ where: { id } });
    if (!run) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Lần đồng bộ không tồn tại' });
    return toRunView(run);
  }

  /**
   * Huỷ run chưa kết thúc: đặt CANCELLED, worker thấy ở lần kiểm kế tiếp (giữa các trang / lô) thì dừng và xoá bảng
   * tạm. Run đã kết thúc thì trả nguyên trạng (huỷ lặp lại không lỗi).
   */
  async cancel(id: string): Promise<DrugSyncRunView> {
    const data: Prisma.DrugSyncRunUpdateManyMutationInput = { status: 'CANCELLED', finishedAt: new Date() };
    await this.prisma.drugSyncRun.updateMany({ where: { id, status: { in: ACTIVE_STATUSES } }, data });
    return this.get(id);
  }
}
