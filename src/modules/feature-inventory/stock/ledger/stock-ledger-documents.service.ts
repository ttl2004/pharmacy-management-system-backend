import { Injectable } from '@nestjs/common';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { addDaysToDateOnly, toDateOnlyString, vietnamDayStartUtc } from 'src/common/utils/date-only.util';
import { resolveBranchScope, scopedBranchFilter } from 'src/modules/feature-auth/permission/branch-scope';
import { PermissionService } from 'src/modules/feature-auth/permission/permission.service';
import { canSeeCost } from '../../core/cost-visibility';
import type { DqgLineInput } from '../../../feature-dqg/dqg-line.rule';
import { StockLedgerDocumentDetailQuery, StockLedgerDocumentsQuery } from '../dtos/stock-ledger-documents.query';
import { decodeLedgerCursor, encodeLedgerCursor } from './ledger-cursor';
import { dqgSummaryByGroup, slotOfMovement, type LedgerDqgSummary } from './ledger-dqg';
import { evaluateLedgerDqgLines, type LedgerDqgLineInput } from './ledger-dqg-line';
import {
  documentLabelPrefix,
  isReversalMovement,
  ledgerTypeOf,
  ledgerTypesOfFilter,
  STOCK_LEDGER_TYPE_LABEL,
} from './ledger-type';
import {
  LedgerDetailMovement,
  LedgerDocSubmission,
  LedgerGroupRow,
  LedgerTakeItem,
  StockLedgerDocumentsRepository,
} from './stock-ledger-documents.repository';

const badRequest = (message: string) => new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message });

/** uuid so khớp không phân biệt hoa thường: chuẩn hoá về chữ thường trước khi so phạm vi/khoá. */
const lower = (id: string | undefined) => id?.toLowerCase();

const notFound = () => new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Phiếu không có trong sổ kho' });

type ProductLike = LedgerDetailMovement['product'];

const dqgInputOf = (product: ProductLike, batchNumber: string): DqgLineInput => ({
  productType: product.type,
  trackBatches: product.trackBatches,
  batchNumber,
  drug: product.drug,
  units: product.units,
});

/**
 * Sổ kho gom theo phiếu: danh sách nhóm (cursor "Xem thêm") và chi tiết một nhóm. Phạm vi chi nhánh, ẩn giá vốn dùng
 * đúng cơ chế của `StockQueryService`. Chỉ đọc.
 */
@Injectable()
export class StockLedgerDocumentsService {
  constructor(
    private readonly repository: StockLedgerDocumentsRepository,
    private readonly permissions: PermissionService,
  ) {}

  async list(query: StockLedgerDocumentsQuery, actor: RequestActor) {
    if (query.fromDate && query.toDate && query.fromDate > query.toDate) {
      throw badRequest('fromDate phải trước hoặc bằng toDate');
    }
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), lower(query.branchId));
    const limit = query.limit;
    const rows = await this.repository.findGroupPage({
      branchId,
      refType: query.refType,
      refId: lower(query.refId),
      productId: lower(query.productId),
      types: ledgerTypesOfFilter(query.type),
      from: query.fromDate ? vietnamDayStartUtc(query.fromDate) : undefined,
      toExclusive: query.toDate ? vietnamDayStartUtc(addDaysToDateOnly(query.toDate, 1)) : undefined,
      cursor: query.cursor ? decodeLedgerCursor(query.cursor) : undefined,
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const showCost = await canSeeCost(this.permissions, actor.user);
    return {
      // Lọc hàng: itemCount nhóm kiểm kho chỉ đếm hàng đó; lọc ngày vẫn đếm đủ dòng phiếu (mọi bút toán cùng lúc xác nhận).
      items: await this.present(page, showCost, !query.productId),
      nextCursor: hasMore && last ? encodeLedgerCursor({ at: last.at, key: last.key }) : null,
    };
  }

  async detail(query: StockLedgerDocumentDetailQuery, actor: RequestActor) {
    // Nhân viên/PM chỉ xem chi nhánh mình: branchId/refId tuỳ ý của chi nhánh khác → 1506 trước khi đọc dữ liệu.
    const requested = lower(query.branchId)!;
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), requested) ?? requested;
    const refId = lower(query.refId)!;
    const { refType, group } = query;
    const [head] = await this.repository.findGroupPage({ branchId, refType, refId, types: [group], take: 1 });
    if (!head) throw notFound();
    const showCost = await canSeeCost(this.permissions, actor.user);
    const [document] = await this.present([head], showCost, true);

    const [all, adjustment, transferFrom, connections, submissions] = await Promise.all([
      this.repository.findDocMovements({ branchId, refType, refId }),
      refType === 'STOCK_ADJUSTMENT' ? this.repository.findAdjustmentWithItems(refId, branchId) : null,
      refType === 'STOCK_TRANSFER' ? this.repository.findTransferFromBranch(refId) : null,
      this.repository.findConnections([branchId]),
      this.repository.findDocSubmissions(branchId, refType, refId),
    ]);
    const adjustmentType = adjustment?.type ?? null;
    const itemOfBatch = new Map<string, LedgerTakeItem>((adjustment?.items ?? []).map((item) => [item.batchId, item]));

    // Mọi bút toán của chứng từ xếp vào slot của builder (để tính ròng đúng); chỉ dòng thuộc nhóm đang xem mới hiện.
    const placed = all.map((m) => ({
      m,
      ledger: ledgerTypeOf(m.type, adjustmentType),
      slot: slotOfMovement({
        refType,
        type: m.type,
        branchId,
        quantity: m.quantity,
        transferFromBranchId: transferFrom,
        adjustmentType,
        itemQuantity: itemOfBatch.get(m.batchId)?.quantity,
      }),
    }));
    const shown = placed.filter((p) => p.ledger === group);
    const movedBatches = new Set(shown.map((p) => p.m.batchId));

    interface Draft {
      id: string;
      at: Date | null;
      product: ProductLike;
      batch: LedgerDetailMovement['batch'];
      batchId: string;
      quantity: number;
      balanceAfter: number;
      unitCost: number | null;
      systemQuantity: number | null;
      actualQuantity: number | null;
      slot: string | null;
      missingCountData: boolean;
      isReversal: boolean;
    }
    const drafts: Draft[] = shown.map(({ m, slot }) => ({
      id: m.id,
      at: m.createdAt,
      product: m.product,
      batch: m.batch,
      batchId: m.batchId,
      quantity: m.quantity,
      balanceAfter: m.balanceAfter,
      unitCost: m.unitCost,
      systemQuantity: group === 'STOCK_TAKE' ? m.balanceAfter - m.quantity : null,
      actualQuantity: group === 'STOCK_TAKE' ? m.balanceAfter : null,
      slot,
      missingCountData: false,
      isReversal: isReversalMovement({
        refType,
        docCancelled: document.document.cancelled,
        type: m.type,
        quantity: m.quantity,
        branchId,
        note: m.note,
        at: m.createdAt,
        cancelledAt: document.document.cancelledAt ? new Date(document.document.cancelledAt) : null,
        transferFromBranchId: transferFrom,
      }),
    }));
    // Kiểm kho: dòng khớp sổ (chênh 0) không có bút toán nên lấy từ dòng phiếu — tồn hệ thống = tồn lô lúc xác nhận;
    // thực đếm = hệ thống + chênh (đúng cách builder tính). Phiếu cũ thiếu số → builder bỏ dòng (MISSING_COUNT_DATA).
    if (group === 'STOCK_TAKE' && adjustment?.type === 'STOCK_TAKE') {
      for (const item of adjustment.items) {
        if (movedBatches.has(item.batchId)) continue;
        const system = item.bookQuantityAtConfirm ?? item.systemQuantity;
        const missing = system === null || item.actualQuantity === null;
        const actual = system === null ? item.actualQuantity : system + item.quantity;
        drafts.push({
          id: item.id,
          at: null,
          product: item.product,
          batch: item.batch,
          batchId: item.batchId,
          quantity: 0,
          balanceAfter: system ?? actual ?? 0,
          unitCost: item.unitCost,
          systemQuantity: system,
          actualQuantity: actual,
          slot: 'TAKE',
          missingCountData: missing,
          isReversal: false,
        });
      }
    }

    const connection = connections.get(branchId);
    const submissionBySlot = new Map<string, LedgerDocSubmission>(submissions.map((sub) => [sub.slot, sub]));
    const dqgResult = connection
      ? evaluateLedgerDqgLines(
          connection.connectedAt,
          drafts.flatMap((d): LedgerDqgLineInput[] =>
            d.slot
              ? [
                  {
                    key: d.id,
                    batchId: d.batchId,
                    at: d.at,
                    quantity: d.quantity,
                    slot: d.slot,
                    line: dqgInputOf(d.product, d.batch.batchNumber),
                    expiryDate: toDateOnlyString(d.batch.expiryDate),
                    missingCountData: d.missingCountData,
                  },
                ]
              : [],
          ),
          {
            extraRows: placed
              .filter((p) => p.ledger !== group && p.slot)
              .map((p) => ({ batchId: p.m.batchId, at: p.m.createdAt, quantity: p.m.quantity, slot: p.slot! })),
            confirmedAt: adjustment?.confirmedAt ?? null,
            submissions: submissionBySlot,
            disconnected: connection.disconnectedAt !== null,
          },
        )
      : null;

    return {
      document,
      lines: drafts.map((d) => ({
        id: d.id,
        at: d.at ? d.at.toISOString() : null,
        product: { id: d.product.id, code: d.product.code, name: d.product.name, type: d.product.type },
        batch: { id: d.batch.id, batchNumber: d.batch.batchNumber, expiryDate: toDateOnlyString(d.batch.expiryDate) },
        quantity: d.quantity,
        balanceAfter: d.balanceAfter,
        unitCost: showCost ? d.unitCost : null,
        systemQuantity: d.systemQuantity,
        actualQuantity: d.actualQuantity,
        isReversal: d.isReversal,
        dqgLine: dqgResult?.get(d.id) ?? null,
      })),
    };
  }

  /** Dòng danh sách: tra mã chứng từ, chi nhánh, người thực hiện, số mặt hàng kiểm kho, liên thông — mỗi thứ một truy vấn cho cả trang. */
  private async present(groups: LedgerGroupRow[], showCost: boolean, fullTakeItemCount: boolean) {
    if (!groups.length) return [];
    const takeIds = fullTakeItemCount
      ? groups.filter((g) => g.type === 'STOCK_TAKE' && g.refType === 'STOCK_ADJUSTMENT').map((g) => g.refId)
      : [];
    const [docs, branches, users, takeCounts, submissions, connections] = await Promise.all([
      this.repository.findDocRefs(groups),
      this.repository.findBranches(groups.map((g) => g.branchId)),
      this.repository.findUserNames(groups.flatMap((g) => (g.createdBy ? [g.createdBy] : []))),
      this.repository.countTakeItems(takeIds),
      this.repository.findSubmissions(groups),
      this.repository.findConnections(groups.map((g) => g.branchId)),
    ]);
    const dqg: Map<string, LedgerDqgSummary | null> = dqgSummaryByGroup(
      groups.map((g) => ({
        key: g.key,
        branchId: g.branchId,
        refType: g.refType,
        refId: g.refId,
        type: g.type,
        at: g.at,
      })),
      submissions,
      connections,
    );
    return groups.map((g) => {
      const doc = docs.get(`${g.refType}:${g.refId}`);
      const branch = branches.get(g.branchId);
      const prefix = documentLabelPrefix(g.refType, g.type);
      return {
        key: g.key,
        at: g.at.toISOString(),
        type: g.type,
        typeLabel: STOCK_LEDGER_TYPE_LABEL[g.type],
        document: {
          refType: g.refType,
          refId: g.refId,
          code: doc?.code ?? null,
          label: doc ? `${prefix} ${doc.code}` : prefix,
          screen: doc?.screen ?? null,
          date: doc?.date ?? null,
          cancelled: doc?.cancelled ?? false,
          cancelledAt: doc?.cancelledAt ?? null,
        },
        branch: branch ?? { id: g.branchId, code: '', name: '' },
        itemCount: takeCounts.get(g.refId) ?? g.itemCount,
        totalQuantity: g.totalQuantity,
        totalValue: showCost ? g.totalValue : null,
        createdBy:
          g.createdBy && users.has(g.createdBy) ? { id: g.createdBy, fullName: users.get(g.createdBy)! } : null,
        dqg: dqg.get(g.key) ?? null,
      };
    });
  }
}
