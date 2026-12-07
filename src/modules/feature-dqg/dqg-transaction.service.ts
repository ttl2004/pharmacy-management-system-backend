import { Injectable } from '@nestjs/common';
import { AdjustmentType, DqgSubmission, DqgSubmissionKind, Prisma, StockRefType } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { todayInVietnam } from 'src/common/utils/date-only.util';
import {
  isInBranchScope,
  resolveBranchScope,
  scopedBranchFilter,
} from 'src/modules/feature-auth/permission/branch-scope';
import { permissionError } from 'src/modules/feature-auth/permission/permission.error';
import { DqgProducerService, DqgScanResult } from './dqg-producer.service';
import { DqgSenderService, DqgSkipped } from './dqg-sender.service';
import {
  DqgCheckRequest,
  DqgDocType,
  DqgSendRequest,
  DqgTransactionsQuery,
  DqgTxStatus,
} from './dtos/dqg-transaction.request';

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

export type DqgDocScreen =
  'sales_order' | 'goods_receipt' | 'purchase_return' | 'stock_count' | 'disposal' | 'internal_use' | 'stock_transfer';

/** Thông tin để FE mở màn chi tiết của chứng từ gốc (FE tự kiểm quyền màn đích). */
export interface DqgDocLink {
  screen: DqgDocScreen;
  /** Id chứng từ gốc (refId). */
  id: string;
  /** Mã thật của chứng từ (không hậu tố -NHAN/-NH…). */
  code: string;
  /** YYYY-MM-DD giờ VN, đúng cột ngày mà bộ lọc from/to của danh sách màn đó dùng. */
  date: string;
}

export const SCREEN_OF_ADJUSTMENT: Record<AdjustmentType, DqgDocScreen> = {
  STOCK_TAKE: 'stock_count',
  DISPOSE: 'disposal',
  RETURN_TO_SUPPLIER: 'purchase_return',
  OTHER: 'internal_use',
};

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
  const failed = ['PENDING', 'REJECTED', 'ERROR', 'FAILED'].includes(row.status);
  return failed && row.lastError ? [row.lastError] : [];
}

/** Xem / gửi / kiểm tra phiếu liên thông do người dùng bấm; làm mới danh sách (quét). Vai trò theo chi nhánh chỉ thấy phiếu chi nhánh mình. */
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
    const links = await this.docLinksOf(rows);
    return {
      hits: rows.map((row) => this.toDto(row as Row, false, links)),
      total,
      page: query.page,
      totalPages: Math.ceil(total / query.limit),
      limit: query.limit,
    };
  }

  async detail(id: string, actor: RequestActor) {
    const row = await this.load(id, actor);
    const dto = this.toDto(row, this.seesPayload(actor), await this.docLinksOf([row]));
    // Bản ghi cũ ngoài phạm vi chưa lưu lý do từng dòng: tính lại (chỉ đọc) để người dùng biết vì sao.
    if (row.status === 'SKIPPED' && !dto.warnings.length) {
      dto.warnings = await this.producer.explainSkipped(row).catch(() => []);
    }
    return dto;
  }

  /** Gửi một phiếu (chưa gửi / FAILED / REJECTED / ERROR / ACCEPTED quá hạn). Không đủ điều kiện → lỗi 1701 kèm lý do. */
  async send(id: string, actor: RequestActor) {
    const row = await this.load(id, actor);
    const blocked = this.sender.sendBlockReason(row);
    if (blocked) throw this.invalidState(blocked);
    const { sentIds, skipped } = await this.sender.sendByIds([id]);
    if (!sentIds.length) throw this.invalidState(skipped[0]?.reason ?? 'Không gửi được phiếu');
    return this.detail(id, actor);
  }

  /**
   * Gửi nhiều phiếu theo thứ tự tạo. Không `ids` = mọi phiếu PENDING trong phạm vi / chi nhánh. Phiếu vừa gửi xong được
   * hỏi trạng thái một lượt (lỗi hỏi không làm hỏng kết quả gửi).
   */
  async sendMany(dto: DqgSendRequest, actor: RequestActor) {
    const scope = resolveBranchScope(actor.user);
    const skipped: DqgSkipped[] = [];
    let ids: string[];
    if (dto.ids) {
      const rows = await this.prisma.dqgSubmission.findMany({
        where: { id: { in: dto.ids } },
        select: { id: true, branchId: true },
      });
      const inScope = new Set(rows.filter((r) => isInBranchScope(scope, r.branchId)).map((r) => r.id));
      ids = [...inScope];
      for (const id of new Set(dto.ids)) {
        if (!inScope.has(id))
          skipped.push({ id, docCode: '', reason: 'Phiếu không tồn tại hoặc ngoài phạm vi chi nhánh' });
      }
    } else {
      const rows = await this.prisma.dqgSubmission.findMany({
        where: { status: 'PENDING', branchId: scopedBranchFilter(scope, dto.branchId) },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
      });
      ids = rows.map((r) => r.id);
    }
    const outcome = await this.sender.sendByIds(ids);
    skipped.push(...outcome.skipped);
    if (outcome.sentIds.length) await this.sender.checkByIds(outcome.sentIds);
    return {
      sent: outcome.sentIds.length,
      skipped,
      results: await this.resultsOf(outcome.sentIds),
    };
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

  /** Kiểm tra nhiều phiếu. Không `ids` = mọi phiếu ACCEPTED trong phạm vi / chi nhánh. */
  async checkMany(dto: DqgCheckRequest, actor: RequestActor) {
    const scope = resolveBranchScope(actor.user);
    const rows = await this.prisma.dqgSubmission.findMany({
      where: {
        status: 'ACCEPTED',
        transactionId: { not: null },
        ...(dto.ids ? { id: { in: dto.ids } } : {}),
        branchId: scopedBranchFilter(scope, dto.branchId),
      },
      select: { id: true, branchId: true },
    });
    const ids = rows.filter((r) => isInBranchScope(scope, r.branchId)).map((r) => r.id);
    const outcome = await this.sender.checkByIds(ids);
    return {
      checked: outcome.checkedIds.length,
      errors: outcome.errors,
      results: await this.resultsOf(ids),
    };
  }

  /** Chỉ lập phiếu từ sổ kho (không gửi, không hỏi trạng thái). */
  async scan(): Promise<DqgScanResult> {
    const result = await this.producer.scan();
    await this.sender.refreshDirtyDue();
    return result;
  }

  private async resultsOf(ids: string[]) {
    if (!ids.length) return [];
    const rows = await this.prisma.dqgSubmission.findMany({
      where: { id: { in: ids } },
      omit: { payload: true, completedPayload: true },
      include: { branch: BRANCH_SELECT },
      orderBy: { createdAt: 'asc' },
    });
    const links = await this.docLinksOf(rows);
    return rows.map((row) => this.toDto(row as Row, false, links));
  }

  private async load(id: string, actor: RequestActor): Promise<Row> {
    const row = await this.prisma.dqgSubmission.findUnique({ where: { id }, include: { branch: BRANCH_SELECT } });
    if (!row) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Phiếu liên thông không tồn tại' });
    if (!isInBranchScope(resolveBranchScope(actor.user), row.branchId)) {
      throw permissionError(ErrorCode.BRANCH_ACCESS_DENIED);
    }
    return row;
  }

  /** Ảnh chụp payload chỉ vai trò toàn chuỗi xem được. */
  private seesPayload(actor: RequestActor): boolean {
    return resolveBranchScope(actor.user).kind === 'ALL';
  }

  /**
   * Link mở chứng từ gốc cho các phiếu: gom `refId` theo `refType`, mỗi loại 1 câu (không N+1). Phiếu tồn đầu
   * (`OPENING_STOCK` / không `refId`) hoặc chứng từ gốc không còn thì không có link.
   * Cột ngày theo bộ lọc from/to của từng màn: đơn hàng `createdAt` (order.service), phiếu nhập `receivedAt` (FE gửi `dateBy:
   * 'receivedAt'` khi có from/to; BE lọc `receivedAt`, null thì lùi về `createdAt`), chuyển hàng `createdAt` (transfer.service), phiếu điều chỉnh `documentDate`
   * (adjustment-list-filters).
   */
  private async docLinksOf(rows: Pick<DqgSubmission, 'id' | 'refType' | 'refId'>[]): Promise<Map<string, DqgDocLink>> {
    const idsOf = (refType: StockRefType) => [
      ...new Set(rows.filter((r) => r.refType === refType && r.refId).map((r) => r.refId as string)),
    ];
    const [orderIds, receiptIds, adjustmentIds, transferIds] = [
      idsOf('ORDER'),
      idsOf('GOODS_RECEIPT'),
      idsOf('STOCK_ADJUSTMENT'),
      idsOf('STOCK_TRANSFER'),
    ];
    const select = { id: true, code: true } as const;
    const [orders, receipts, adjustments, transfers] = await Promise.all([
      orderIds.length
        ? this.prisma.order.findMany({ where: { id: { in: orderIds } }, select: { ...select, createdAt: true } })
        : [],
      receiptIds.length
        ? this.prisma.goodsReceipt.findMany({
            where: { id: { in: receiptIds } },
            select: { ...select, createdAt: true, receivedAt: true },
          })
        : [],
      adjustmentIds.length
        ? this.prisma.stockAdjustment.findMany({
            where: { id: { in: adjustmentIds } },
            select: { ...select, type: true, documentDate: true },
          })
        : [],
      transferIds.length
        ? this.prisma.stockTransfer.findMany({
            where: { id: { in: transferIds } },
            select: { ...select, createdAt: true },
          })
        : [],
    ]);
    // Khoá theo refType + id để id trùng giữa các bảng (không xảy ra với uuid) cũng không lẫn.
    const keyed = new Map<string, DqgDocLink>();
    const add = (refType: StockRefType, screen: DqgDocScreen, doc: { id: string; code: string }, date: Date) =>
      keyed.set(`${refType}:${doc.id}`, { screen, id: doc.id, code: doc.code, date: todayInVietnam(date) });
    for (const o of orders) add('ORDER', 'sales_order', o, o.createdAt);
    for (const r of receipts) add('GOODS_RECEIPT', 'goods_receipt', r, r.receivedAt ?? r.createdAt);
    for (const a of adjustments) add('STOCK_ADJUSTMENT', SCREEN_OF_ADJUSTMENT[a.type], a, a.documentDate);
    for (const t of transfers) add('STOCK_TRANSFER', 'stock_transfer', t, t.createdAt);
    const result = new Map<string, DqgDocLink>();
    for (const row of rows) {
      const link = row.refType && row.refId ? keyed.get(`${row.refType}:${row.refId}`) : undefined;
      if (link) result.set(row.id, link);
    }
    return result;
  }

  private toDto(row: Row, withPayload: boolean, links: Map<string, DqgDocLink>) {
    const warnings = Array.isArray(row.warnings)
      ? (row.warnings as unknown[]).filter((w) => typeof w === 'string')
      : [];
    return {
      id: row.id,
      docType: DOC_TYPE[row.kind],
      docCode: row.referenceNumber,
      // Phiếu tồn đầu không có chứng từ gốc: dùng id phiếu.
      docId: row.refId ?? row.id,
      docLink: links.get(row.id) ?? null,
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
