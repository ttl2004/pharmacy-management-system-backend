import { Injectable } from '@nestjs/common';
import { DqgSubmission, DqgSubmissionKind, DqgSubmissionStatus, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import {
  isInBranchScope,
  resolveBranchScope,
  scopedBranchFilter,
} from 'src/modules/feature-auth/permission/branch-scope';
import { permissionError } from 'src/modules/feature-auth/permission/permission.error';
import { DqgProducerService, DqgScanResult } from './dqg-producer.service';
import { DqgSenderService, POLL_DEADLINE_MS } from './dqg-sender.service';
import { DqgDocType, DqgTransactionsQuery, DqgTxStatus } from './dtos/dqg-transaction.request';

/** Phiếu đã có kết quả cuối: được đặt lại để gửi lại. */
const RETRYABLE: DqgSubmissionStatus[] = ['COMPLETED', 'REJECTED', 'ERROR', 'FAILED', 'SKIPPED'];

const DOC_TYPE: Record<DqgSubmissionKind, DqgDocType> = {
  STOCK_IN: 'stock_in',
  STOCK_OUT: 'stock_out',
  STOCK_TAKING: 'stock_taking',
};
const KIND_OF_DOC_TYPE: Record<DqgDocType, DqgSubmissionKind> = {
  stock_in: 'STOCK_IN',
  stock_out: 'STOCK_OUT',
  stock_taking: 'STOCK_TAKING',
};

const BRANCH_SELECT = { select: { name: true } } as const;

type Row = DqgSubmission & { branch: { name: string } };

/** Điều kiện lọc theo `DqgTxStatus` của FE (ACCEPTED tách `accepted`/`processing` theo đã được hỏi trạng thái chưa). */
function statusWhere(status: DqgTxStatus): Prisma.DqgSubmissionWhereInput {
  switch (status) {
    case 'not_sent':
      return { status: { in: ['PENDING', 'SENDING'] } };
    case 'accepted':
      return { status: 'ACCEPTED', lastPolledAt: null };
    case 'processing':
      return { status: 'ACCEPTED', lastPolledAt: { not: null } };
    case 'completed':
      return { status: 'COMPLETED' };
    case 'rejected':
      return { status: { in: ['REJECTED', 'FAILED'] } };
    case 'error':
      return { status: 'ERROR' };
    case 'skipped':
      return { status: 'SKIPPED' };
  }
}

function txStatusOf(row: Pick<DqgSubmission, 'status' | 'lastPolledAt'>): DqgTxStatus {
  switch (row.status) {
    case 'PENDING':
    case 'SENDING':
      return 'not_sent';
    case 'ACCEPTED':
      return row.lastPolledAt ? 'processing' : 'accepted';
    case 'COMPLETED':
      return 'completed';
    case 'REJECTED':
    case 'FAILED':
      return 'rejected';
    case 'ERROR':
      return 'error';
    case 'SKIPPED':
      return 'skipped';
  }
}

/** Chuỗi lỗi trong body 400 của CSDL Dược (cấu trúc không cố định): gom mọi chuỗi con để người dùng đọc nguyên văn. */
function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') return value ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringsOf);
  return [];
}

function messagesOf(row: DqgSubmission): string[] {
  const raw = row.messages as unknown;
  const fromBody = Array.isArray(raw) ? stringsOf(raw) : stringsOf((raw as { body?: unknown } | null)?.body);
  if (fromBody.length) return fromBody;
  const failed = ['REJECTED', 'ERROR', 'FAILED'].includes(row.status);
  return failed && row.lastError ? [row.lastError] : [];
}

/** Xem / gửi lại / kiểm tra phiếu liên thông; chạy tay quét + gửi + poll. Vai trò theo chi nhánh chỉ thấy phiếu chi nhánh mình. */
@Injectable()
export class DqgTransactionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly producer: DqgProducerService,
    private readonly sender: DqgSenderService,
  ) {}

  async list(query: DqgTransactionsQuery, actor: RequestActor) {
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), query.branchId);
    const search = query.search?.trim();
    const and: Prisma.DqgSubmissionWhereInput[] = [];
    if (query.status) and.push(statusWhere(query.status));
    if (search) {
      and.push({
        OR: [
          { referenceNumber: { contains: search, mode: 'insensitive' } },
          { transactionId: { contains: search, mode: 'insensitive' } },
        ],
      });
    }
    const where: Prisma.DqgSubmissionWhereInput = {
      branchId,
      kind: query.docType && KIND_OF_DOC_TYPE[query.docType],
      refId: query.docId,
      // Ngày theo giờ Việt Nam, gồm cả hai đầu.
      createdAt: {
        ...(query.from ? { gte: new Date(`${query.from}T00:00:00+07:00`) } : {}),
        ...(query.to ? { lte: new Date(`${query.to}T23:59:59.999+07:00`) } : {}),
      },
      AND: and,
    };
    const [rows, total] = await Promise.all([
      this.prisma.dqgSubmission.findMany({
        where,
        // Danh sách không kèm payload (nặng): xem ở chi tiết.
        omit: { payload: true, completedPayload: true },
        include: { branch: BRANCH_SELECT },
        orderBy: { createdAt: 'desc' },
        take: query.limit,
        skip: (query.page - 1) * query.limit,
      }),
      this.prisma.dqgSubmission.count({ where }),
    ]);
    return {
      hits: rows.map((row) => this.toDto(row as Row, false)),
      total,
      page: query.page,
      totalPages: Math.ceil(total / query.limit),
      limit: query.limit,
    };
  }

  async detail(id: string, actor: RequestActor) {
    return this.toDto(await this.load(id, actor), this.seesPayload(actor));
  }

  /**
   * Gửi lại: đặt PENDING (attempts = 0). Phiếu thuộc chứng từ gốc được dựng lại từ sổ kho trước: payload khác thì
   * producer đã tự đặt PENDING, giống thì đặt lại như cũ. Đang chờ gửi / đang gửi / chờ kết quả thì từ chối.
   */
  async send(id: string, actor: RequestActor) {
    const row = await this.load(id, actor);
    if (!(await this.hasConnection(row.branchId))) {
      throw this.invalidState('Chi nhánh đã ngắt kết nối CSDL Dược, hãy kết nối lại trước khi gửi');
    }
    if (!this.canRetry(row)) throw this.invalidState('Phiếu đang chờ gửi hoặc chờ kết quả, không gửi lại được');
    if (row.refType && row.refId) {
      const branch = await this.producer.findLinkedBranch(row.branchId);
      if (branch) await this.producer.refreshGroup(branch, row.refType, row.refId);
    }
    // Producer có thể vừa đổi phiếu (đặt PENDING, SKIPPED, bỏ payload…): đọc lại rồi mới đặt lại.
    const fresh = await this.load(id, actor);
    if (!this.canRetry(fresh)) throw this.invalidState('Phiếu vừa đổi trạng thái, không gửi lại được — xem lại phiếu');
    if (!fresh.payload) throw this.invalidState('Phiếu không còn dòng hợp lệ nào để gửi (xem cảnh báo của phiếu)');
    const { count } = await this.prisma.dqgSubmission.updateMany({
      where: { id, status: fresh.status, payload: { not: Prisma.DbNull } },
      data: {
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: null,
        lastError: null,
        transactionId: null,
        messages: Prisma.DbNull,
        completedAt: null,
        lastPolledAt: null,
        dirty: false,
      },
    });
    if (!count) throw this.invalidState('Phiếu vừa đổi trạng thái, không gửi lại được — thử lại sau');
    return this.detail(id, actor);
  }

  /** Hỏi trạng thái ngay (chỉ phiếu đã được CSDL Dược tiếp nhận và có mã giao dịch). */
  async check(id: string, actor: RequestActor) {
    const row = await this.load(id, actor);
    if (row.status !== 'ACCEPTED' || !row.transactionId) {
      throw this.invalidState('Chỉ kiểm tra được phiếu đã gửi và đang chờ kết quả từ CSDL Dược');
    }
    await this.sender.checkNow(row);
    return this.detail(id, actor);
  }

  /** Chạy ngay một lượt quét + gửi + poll (để thử, không chờ cron và không cần `DQG_SUBMIT_ENABLED`). Toàn chuỗi. */
  async scan(actor: RequestActor): Promise<{ scan: DqgScanResult; sent: number; polled: number }> {
    if (resolveBranchScope(actor.user).kind !== 'ALL') throw permissionError(ErrorCode.BRANCH_ACCESS_DENIED);
    const scan = await this.producer.scan();
    const sent = await this.sender.sendDue();
    const polled = await this.sender.pollDue();
    return { scan, sent, polled };
  }

  private async load(id: string, actor: RequestActor): Promise<Row> {
    const row = await this.prisma.dqgSubmission.findUnique({ where: { id }, include: { branch: BRANCH_SELECT } });
    if (!row) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Phiếu liên thông không tồn tại' });
    if (!isInBranchScope(resolveBranchScope(actor.user), row.branchId)) {
      throw permissionError(ErrorCode.BRANCH_ACCESS_DENIED);
    }
    return row;
  }

  private async hasConnection(branchId: string): Promise<boolean> {
    return !!(await this.prisma.branchDqgConnection.findFirst({
      where: { branchId, disconnectedAt: null },
      select: { branchId: true },
    }));
  }

  /** Đã có kết quả cuối, hoặc ACCEPTED đã quá hạn hỏi trạng thái (poll sẽ chuyển ERROR). */
  private canRetry(row: Pick<DqgSubmission, 'status' | 'sentAt'>): boolean {
    if (RETRYABLE.includes(row.status)) return true;
    return row.status === 'ACCEPTED' && !!row.sentAt && Date.now() - row.sentAt.getTime() > POLL_DEADLINE_MS;
  }

  /** Ảnh chụp payload chỉ vai trò toàn chuỗi xem được. */
  private seesPayload(actor: RequestActor): boolean {
    return resolveBranchScope(actor.user).kind === 'ALL';
  }

  private toDto(row: Row, withPayload: boolean) {
    const warnings = Array.isArray(row.warnings)
      ? (row.warnings as unknown[]).filter((w) => typeof w === 'string')
      : [];
    return {
      id: row.id,
      docType: DOC_TYPE[row.kind],
      docCode: row.referenceNumber,
      // Phiếu tồn đầu không có chứng từ gốc: dùng id phiếu.
      docId: row.refId ?? row.id,
      branchId: row.branchId,
      branchName: row.branch.name,
      status: txStatusOf(row),
      transactionId: row.transactionId,
      sentAt: row.sentAt?.toISOString() ?? null,
      lastCheckedAt: row.lastPolledAt?.toISOString() ?? null,
      checkCount: 0,
      messages: messagesOf(row),
      warnings,
      ...(withPayload ? { payloadSnapshot: row.payload ?? undefined } : {}),
    };
  }

  private invalidState(message: string) {
    return new ErrorException({ code: ErrorCode.INVALID_DOCUMENT_STATE, message });
  }
}
