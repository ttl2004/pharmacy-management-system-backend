import { Injectable } from '@nestjs/common';
import { BatchStatus, Prisma, RecordStatus, StockMovementType, StockRefType, TransferStatus } from '@prisma/client';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { DqgDocumentGuard } from 'src/providers/dqg-document-guard/dqg-document-guard.service';
import { ErrorCode } from 'src/common/types/error-code';
import { escapeLike } from 'src/common/utils/like-pattern.util';
import {
  addDaysToDateOnly,
  daysBetweenDateOnly,
  toDateOnlyString,
  todayInVietnam,
  vietnamDayStartUtc,
} from 'src/common/utils/date-only.util';
import { permissionError } from 'src/modules/feature-auth/permission/permission.error';
import { BranchScope, isInBranchScope, resolveBranchScope } from 'src/modules/feature-auth/permission/branch-scope';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import type { AuditEntry, AuditJson } from 'src/providers/audit-log/audit-log.types';
import { DocumentCodeService } from '../core/document-code.service';
import {
  assertNoDuplicateBatches,
  badRequest,
  documentErrors,
  invalidReference,
  inventoryError,
} from '../core/inventory.error';
import { resolveWriteBranch, TransferSide, transferWhere } from '../core/inventory-scope';
import { InventoryTransactions } from '../core/inventory-transactions';
import { AUDIT_ENTITY, MAX_DOCUMENT_LINES } from '../core/inventory.constants';
import { StockIntakeService } from '../core/stock-intake.service';
import type { LockedBatch } from '../core/stock-ledger.repository';
import { StockLedgerService } from '../core/stock-ledger.service';
import {
  CancelTransferRequest,
  CreateTransferRequest,
  ReceiveTransferRequest,
  TransferQuery,
  UpdateTransferRequest,
} from './dtos/transfer.request';
import { TransferDetail, TransferHead, TransferRepository } from './repositories/transfer.repository';

/**
 * Phần chung của mọi dòng nhật ký phiếu điều chuyển: nhãn + từ khoá = mã phiếu (D8), phạm vi = [gửi, nhận] — cả hai
 * chi nhánh đều thấy phiếu. `extraBranches`: chi nhánh nhận cũ khi sửa phiếu đổi nơi nhận.
 */
function transferAudit(
  head: Pick<TransferHead, 'id' | 'code' | 'fromBranchId' | 'toBranchId'>,
  extraBranches: readonly string[] = [],
) {
  return {
    entityType: AUDIT_ENTITY.STOCK_TRANSFER,
    entityId: head.id,
    entityLabel: head.code,
    branchIds: [...new Set([head.fromBranchId, head.toBranchId, ...extraBranches])],
    searchTerms: [head.code],
  };
}

/** Dòng nhật ký đổi trạng thái (thiếu `event`/`reason`: caller chọn theo bước — xuất/nhận thiếu bắt buộc lý do). */
function statusAudit(head: TransferHead, from: TransferStatus, to: TransferStatus) {
  return { ...transferAudit(head), before: { status: from }, after: { status: to } };
}

/** `note` là lý do chuyển (bắt buộc): chuỗi toàn khoảng trắng qua được `@IsNotEmpty` nên kiểm lại sau khi cắt. */
function transferReason(note: string): string {
  const reason = note.trim();
  if (!reason) throw badRequest('Cần nhập lý do chuyển (note)');
  return reason;
}

/**
 * Giá vốn mỗi dòng đã chốt lúc xuất (bút toán TRANSFER_OUT). Phiếu đã xuất mà thiếu giá là lỗi lập trình, không phải lỗi
 * nghiệp vụ — báo lỗi ngay thay vì âm thầm nhận hàng với giá vốn 0.
 */
function shipCostOf(costs: Map<string, number | null>, itemId: string): number {
  const cost = costs.get(itemId);
  if (cost === undefined || cost === null) throw new Error(`Dòng điều chuyển ${itemId} không có giá vốn lúc xuất`);
  return cost;
}

/** Số thực nhận từng dòng: không gửi = nhận đủ; nhận > gửi → 1002; nhận thiếu thiếu lý do → 1002. */
function receivedLines(
  items: readonly { id: string; quantity: number }[],
  dto: ReceiveTransferRequest | undefined,
): { itemId: string; receivedQuantity: number; varianceReason: string | null }[] {
  const byItem = new Map((dto?.lines ?? []).map((l) => [l.itemId, l]));
  for (const itemId of byItem.keys()) {
    if (!items.some((i) => i.id === itemId)) throw badRequest(`dòng ${itemId} không thuộc phiếu`);
  }
  return items.map((item, index) => {
    const line = byItem.get(item.id);
    const qty = line?.receivedQuantity ?? item.quantity;
    if (qty > item.quantity) throw badRequest(`Dòng ${index + 1}: số nhận vượt số gửi (${item.quantity})`);
    const reason = line?.varianceReason?.trim() || null;
    if (qty < item.quantity && !reason) throw badRequest(`Dòng ${index + 1}: nhận thiếu phải ghi lý do lệch`);
    return { itemId: item.id, receivedQuantity: qty, varianceReason: qty < item.quantity ? reason : null };
  });
}

/** Hao hụt từ ngưỡng này (đồng) trở lên → nhật ký mức cao. */
const SHORT_HIGH_AMOUNT = 1_000_000n;
/** Hoặc thiếu từ tỉ lệ này của tổng số gửi trở lên (%). */
const SHORT_HIGH_PERCENT = 10;

/** Tiền hao hụt + chi tiết từng dòng cho nhật ký `TRANSFER.RECEIVED_SHORT`; vượt ngưỡng thì nâng lên mức cao. */
function shortAudit(
  lines: readonly { itemId: string; sent: number; received: number; short: number; unitCost: number }[],
  items: readonly { quantity: number }[],
): { amount: bigint; metadata: AuditJson; severity?: 2 } {
  const amount = lines.reduce((sum, line) => sum + BigInt(line.short) * BigInt(line.unitCost), 0n);
  const shortQty = lines.reduce((sum, line) => sum + line.short, 0);
  const sentQty = items.reduce((sum, item) => sum + item.quantity, 0);
  const high = amount >= SHORT_HIGH_AMOUNT || shortQty * 100 >= sentQty * SHORT_HIGH_PERCENT;
  return {
    amount,
    metadata: {
      shortLines: lines.map(({ itemId, sent, received, short, unitCost }) => ({
        itemId,
        sent,
        received,
        short,
        unitCost,
      })),
    },
    ...(high ? { severity: 2 as const } : {}),
  };
}

/** Lô ở chi nhánh nhận của từng dòng. `intake` luôn trả đủ; thiếu là lỗi lập trình (tránh ghi NULL vào toBatchId). */
function destinationBatchOf(batchIdByRefItem: Map<string, string>, itemId: string): string {
  const batchId = batchIdByRefItem.get(itemId);
  if (!batchId) throw new Error(`Dòng điều chuyển ${itemId} không có lô nhận`);
  return batchId;
}

/** Lọc danh sách theo chiều: PM chọn phiếu mình gửi đi / nhận về; không chọn thì thấy cả hai. */
function sideOf(direction: TransferQuery['direction']): TransferSide {
  if (direction === 'outgoing') return 'from';
  if (direction === 'incoming') return 'to';
  return 'either';
}

const errors = documentErrors('Phiếu điều chuyển');

/**
 * Điều chuyển giữa hai chi nhánh: PENDING → IN_TRANSIT (trừ kho gửi) → RECEIVED (cộng kho nhận) / CANCELLED.
 *
 * - Lập/xuất/huỷ: chi nhánh GỬI. Nhận: chi nhánh NHẬN. Đọc: cả hai (ma trận kho).
 * - Hàng rời kho gửi ngay lúc xuất — không bán nhầm hàng đang trên đường.
 * - K5: huỷ khi đang IN_TRANSIT → hoàn về ĐÚNG lô gửi bằng bút toán TRANSFER_IN.
 * - Nhận: theo số thực nhận từng dòng (nhận thiếu bắt buộc lý do; phần thiếu là hao hụt trên đường, như mock).
 */
@Injectable()
export class TransferService {
  constructor(
    private readonly transfers: TransferRepository,
    private readonly transactions: InventoryTransactions,
    private readonly ledger: StockLedgerService,
    private readonly intake: StockIntakeService,
    private readonly codes: DocumentCodeService,
    private readonly audit: AuditLogService,
    private readonly dqgGuard: DqgDocumentGuard,
  ) {}

  async list(query: TransferQuery, actor: RequestActor) {
    const scope = resolveBranchScope(actor.user);
    const conditions: Prisma.StockTransferWhereInput[] = [transferWhere(scope, sideOf(query.direction))];
    if (query.fromBranchId) conditions.push({ fromBranchId: query.fromBranchId });
    if (query.toBranchId) conditions.push({ toBranchId: query.toBranchId });
    if (query.status) conditions.push({ status: query.status });
    if (query.fromDate) conditions.push({ createdAt: { gte: vietnamDayStartUtc(query.fromDate) } });
    if (query.toDate) conditions.push({ createdAt: { lt: vietnamDayStartUtc(addDaysToDateOnly(query.toDate, 1)) } });
    if (query.search) conditions.push({ code: { contains: escapeLike(query.search), mode: 'insensitive' } });
    const page = await this.transfers.findPage({ AND: conditions }, query.page, query.limit);
    return { ...page, hits: await this.dqgGuard.withFlags(StockRefType.STOCK_TRANSFER, page.hits) };
  }

  /**
   * Hàng đi đường: mọi phiếu IN_TRANSIT (kèm dòng + lô) mà chi nhánh `branchId` gửi đi hoặc sẽ nhận, trong phạm vi
   * người gọi. Một request thay cho list + chi tiết từng phiếu. ADMIN bỏ trống `branchId` = toàn chuỗi.
   */
  inTransit(branchId: string | undefined, actor: RequestActor): Promise<TransferDetail[]> {
    const conditions: Prisma.StockTransferWhereInput[] = [
      transferWhere(resolveBranchScope(actor.user), 'either'),
      { status: TransferStatus.IN_TRANSIT },
    ];
    if (branchId) conditions.push({ OR: [{ fromBranchId: branchId }, { toBranchId: branchId }] });
    return this.transfers.findDetails({ AND: conditions });
  }

  /** Danh sách chi nhánh nhận cho form lập phiếu — `GET /branch` bị ép theo phạm vi nên PM chỉ thấy chi nhánh mình. */
  destinations() {
    return this.transfers.findActiveBranches();
  }

  async getDetail(id: string, actor: RequestActor) {
    const transfer = await this.transfers.findDetail(id, transferWhere(resolveBranchScope(actor.user), 'either'));
    if (!transfer) throw errors.notFound();
    return this.dqgGuard.withFlag(StockRefType.STOCK_TRANSFER, transfer);
  }

  async create(dto: CreateTransferRequest, actor: RequestActor): Promise<TransferDetail> {
    const scope = resolveBranchScope(actor.user);
    const fromBranchId = resolveWriteBranch(scope, dto.fromBranchId, 'Cần chọn chi nhánh gửi (fromBranchId)');
    const actorId = actor.user.userId;
    if (fromBranchId === dto.toBranchId) throw inventoryError(ErrorCode.TRANSFER_SAME_BRANCH);
    if (dto.items.length > MAX_DOCUMENT_LINES) {
      throw inventoryError(ErrorCode.DOCUMENT_LINE_LIMIT, `tối đa ${MAX_DOCUMENT_LINES} dòng`);
    }
    const batchIds = dto.items.map((item) => item.batchId);
    assertNoDuplicateBatches(batchIds);
    const note = transferReason(dto.note);

    return this.transactions.run(async ({ tx }) => {
      await this.assertBranchesActive(tx, [fromBranchId, dto.toBranchId]);
      const batches = await this.transfers.findBatches(tx, batchIds);
      const batchById = new Map(batches.map((batch) => [batch.id, batch]));
      const today = todayInVietnam();

      const items = dto.items.map((item, index) => {
        const batch = batchById.get(item.batchId);
        if (!batch || batch.branchId !== fromBranchId) {
          throw invalidReference(`dòng ${index + 1}: lô không thuộc chi nhánh gửi`);
        }
        this.assertBatchShippable(batch, today);
        // Kiểm sớm cho người dùng biết ngay; kiểm thật (có khoá) nằm ở lúc xuất hàng.
        if (batch.quantityOnHand - batch.reservedQuantity < item.quantity) {
          throw inventoryError(ErrorCode.INSUFFICIENT_STOCK, `lô ${batch.batchNumber}`);
        }
        return { batchId: item.batchId, productId: batch.productId, quantity: item.quantity, note: item.note ?? null };
      });

      const code = await this.codes.next(tx, 'STOCK_TRANSFER');
      const { id } = await this.transfers.createHeader(tx, {
        code,
        fromBranchId,
        toBranchId: dto.toBranchId,
        note,
        createdBy: actorId,
      });
      await this.transfers.createItems(
        tx,
        items.map((item) => ({ ...item, transferId: id, createdBy: actorId })),
      );
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'TRANSFER.CREATED',
          ...transferAudit({ id, code, fromBranchId, toBranchId: dto.toBranchId }),
          after: { code, fromBranchId, toBranchId: dto.toBranchId, lines: items.length },
          reason: note,
        },
      ]);
      return this.mustFind(tx, id);
    });
  }

  /**
   * Sửa phiếu PENDING (chưa trừ kho): thay chi nhánh nhận, ghi chú, toàn bộ dòng — cùng luật kiểm như lập phiếu. Chỉ phía
   * gửi sửa được; chiếm phiếu bằng cập nhật có điều kiện PENDING (sửa song song với gửi hàng → 1701).
   */
  async update(id: string, dto: UpdateTransferRequest, actor: RequestActor): Promise<TransferDetail> {
    const scope = resolveBranchScope(actor.user);
    const actorId = actor.user.userId;
    if (dto.items.length > MAX_DOCUMENT_LINES) {
      throw inventoryError(ErrorCode.DOCUMENT_LINE_LIMIT, `tối đa ${MAX_DOCUMENT_LINES} dòng`);
    }
    const batchIds = dto.items.map((item) => item.batchId);
    assertNoDuplicateBatches(batchIds);
    const note = transferReason(dto.note);

    return this.transactions.run(async ({ tx }) => {
      const head = await this.loadForSide(tx, id, scope, 'from');
      if (head.status !== TransferStatus.PENDING) throw errors.wrongState(head.status);
      if (head.fromBranchId === dto.toBranchId) throw inventoryError(ErrorCode.TRANSFER_SAME_BRANCH);
      await this.assertBranchesActive(tx, [head.fromBranchId, dto.toBranchId]);
      const claimed = await this.transfers.transition(tx, id, TransferStatus.PENDING, {
        toBranchId: dto.toBranchId,
        note,
        updatedAt: new Date(),
        updatedBy: actorId,
      });
      if (!claimed) throw errors.wrongState();

      const batches = await this.transfers.findBatches(tx, batchIds);
      const batchById = new Map(batches.map((batch) => [batch.id, batch]));
      const today = todayInVietnam();
      const items = dto.items.map((item, index) => {
        const batch = batchById.get(item.batchId);
        if (!batch || batch.branchId !== head.fromBranchId) {
          throw invalidReference(`dòng ${index + 1}: lô không thuộc chi nhánh gửi`);
        }
        this.assertBatchShippable(batch, today);
        if (batch.quantityOnHand - batch.reservedQuantity < item.quantity) {
          throw inventoryError(ErrorCode.INSUFFICIENT_STOCK, `lô ${batch.batchNumber}`);
        }
        return {
          transferId: id,
          batchId: item.batchId,
          productId: batch.productId,
          quantity: item.quantity,
          note: item.note ?? null,
          createdBy: actorId,
        };
      });
      await this.transfers.replaceItems(tx, id, items);
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'TRANSFER.UPDATED',
          // Đổi nơi nhận: chi nhánh nhận cũ vẫn phải thấy dòng này (phiếu vừa rời khỏi phạm vi của họ).
          ...transferAudit({ ...head, toBranchId: dto.toBranchId }, [head.toBranchId]),
          before: { toBranchId: head.toBranchId, note: head.note },
          after: { toBranchId: dto.toBranchId, note, lines: items.length },
          reason: note,
        },
      ]);
      return this.mustFind(tx, id);
    });
  }

  /** PENDING → IN_TRANSIT: khoá lô gửi, kiểm lại trạng thái/hạn/tồn, ghi TRANSFER_OUT (âm). */
  async ship(id: string, actor: RequestActor): Promise<TransferDetail> {
    const scope = resolveBranchScope(actor.user);
    const actorId = actor.user.userId;
    const now = new Date();

    return this.transactions.run(async (ctx) => {
      const { tx } = ctx;
      const head = await this.loadForSide(tx, id, scope, 'from');
      if (head.status !== TransferStatus.PENDING) throw errors.wrongState(head.status);
      // Lý do chuyển (note) là lý do bắt buộc của TRANSFER.SHIPPED. Phiếu lập trước khi note thành bắt buộc có thể
      // trống: phải sửa phiếu bổ sung lý do rồi mới xuất được.
      const reason = head.note?.trim();
      if (!reason) throw badRequest('Phiếu chưa có lý do chuyển — sửa phiếu, nhập lý do (note) rồi xuất hàng');
      // Xuất cần cả hai chi nhánh còn hoạt động: không gửi hàng tới nơi đã ngừng nhận.
      await this.assertBranchesActive(tx, [head.fromBranchId, head.toBranchId]);

      // Chiếm phiếu trước mọi việc khác: request thứ hai (bấm đúp) dừng ở đây với 1701, không trừ kho lần hai.
      // Thứ tự khoá luôn là dòng phiếu → các lô (theo id), giống phiếu nhập, nên hai thao tác không khoá chéo nhau.
      const claimed = await this.transfers.transition(tx, id, TransferStatus.PENDING, {
        status: TransferStatus.IN_TRANSIT,
        shippedAt: now,
        shippedBy: actorId,
        updatedAt: now,
        updatedBy: actorId,
      });
      if (!claimed) throw errors.wrongState();

      const items = await this.transfers.findItems(tx, id);
      const batchIds = items.map((item) => item.batchId);
      // Chi nhánh nhận phải nhận được đúng các lô này (cùng luật `intake`): lô trùng số khác hạn dùng, lô đang cách ly.
      // Lỗi ở đây để bên gửi xử lý trước khi hàng rời kho, thay vì phiếu kẹt IN_TRANSIT (chỉ ADMIN huỷ được).
      await this.intake.assertCanIntake(ctx, {
        branchId: head.toBranchId,
        lines: items.map((item) => ({
          productId: item.productId,
          batchNumber: item.batch.batchNumber,
          manufacturingDate: item.batch.manufacturingDate,
          expiryDate: item.batch.expiryDate,
          quantity: item.quantity,
          unitCost: 0,
          supplierId: item.batch.supplierId,
          goodsReceiptItemId: null,
          refItemId: item.id,
        })),
      });
      const locked = await this.ledger.lockBatches(ctx, batchIds);
      const batchById = new Map(locked.map((batch) => [batch.id, batch]));
      const today = todayInVietnam();
      const entries = items.map((item) => {
        const batch = batchById.get(item.batchId);
        if (!batch) throw new Error(`Lô ${item.batchId} của phiếu điều chuyển không còn tồn tại`);
        this.assertBatchShippable(batch, today);
        return {
          batchId: item.batchId,
          type: StockMovementType.TRANSFER_OUT,
          quantity: -item.quantity,
          unitCost: batch.importPrice,
          refType: StockRefType.STOCK_TRANSFER,
          refId: id,
          refItemId: item.id,
        };
      });
      await this.ledger.apply(ctx, entries, actorId, { preLocked: locked });

      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'TRANSFER.SHIPPED',
          ...statusAudit(head, TransferStatus.PENDING, TransferStatus.IN_TRANSIT),
          reason,
        },
      ]);
      return this.mustFind(tx, id);
    });
  }

  /**
   * IN_TRANSIT → RECEIVED: tạo/gộp lô cùng số ở chi nhánh nhận (giá vốn chốt lúc xuất), ghi TRANSFER_IN. `dto.lines` (tuỳ chọn): số thực nhận từng dòng (0..số gửi), nhận thiếu bắt buộc lý do — như
   * mock. Kho nhận chỉ cộng số thực nhận; phần thiếu ghi lý do lệch trên dòng VÀ thành hao hụt (DISPOSE) ở chi nhánh nhận
   * với giá chốt lúc xuất (T1) — không còn hàng rời chi nhánh gửi mà không nằm ở sổ nào.
   */
  async receive(id: string, actor: RequestActor, dto?: ReceiveTransferRequest): Promise<TransferDetail> {
    const scope = resolveBranchScope(actor.user);
    const actorId = actor.user.userId;
    const now = new Date();

    return this.transactions.run(async (ctx) => {
      const { tx } = ctx;
      const head = await this.loadForSide(tx, id, scope, 'to');
      if (head.status !== TransferStatus.IN_TRANSIT) throw errors.wrongState(head.status);
      // Chỉ chi nhánh nhận cần hoạt động; chi nhánh gửi đã giao xong hàng từ lúc xuất.
      await this.assertBranchesActive(tx, [head.toBranchId]);

      // Chiếm phiếu trước (bấm đúp → 1701), rồi mới khoá lô ở chi nhánh nhận.
      const claimed = await this.transfers.transition(tx, id, TransferStatus.IN_TRANSIT, {
        status: TransferStatus.RECEIVED,
        receivedAt: now,
        receivedBy: actorId,
        updatedAt: now,
        updatedBy: actorId,
      });
      if (!claimed) throw errors.wrongState();

      const allItems = await this.transfers.findItems(tx, id);
      const received = receivedLines(allItems, dto);
      await this.transfers.setReceived(tx, received, actorId);
      const receivedById = new Map(received.map((r) => [r.itemId, r.receivedQuantity]));
      // Mọi dòng đều có lô nhận, kể cả dòng nhận 0 (intake số lượng 0 chỉ tạo lô) — phần thiếu ghi hao hụt vào lô đó.
      const items = allItems;
      const costs = await this.transfers.findShipCosts(tx, id);
      // `intake` cần mỗi (sản phẩm, số lô) xuất hiện một lần: lúc lập phiếu đã cấm trùng lô, và mỗi lô gửi là duy nhất
      // theo (chi nhánh, sản phẩm, số lô).
      const { batchIdByRefItem, auditEntries } = await this.intake.intake(ctx, {
        branchId: head.toBranchId,
        type: StockMovementType.TRANSFER_IN,
        refType: StockRefType.STOCK_TRANSFER,
        refId: id,
        actorId,
        lines: items.map((item) => ({
          productId: item.productId,
          batchNumber: item.batch.batchNumber,
          manufacturingDate: item.batch.manufacturingDate,
          expiryDate: item.batch.expiryDate,
          quantity: receivedById.get(item.id) ?? item.quantity,
          unitCost: shipCostOf(costs, item.id),
          // Truy vết: lô MỚI sinh ra ở chi nhánh nhận mang NCC của lô gốc; gộp vào lô đã có thì lô đó giữ NCC của nó.
          supplierId: item.batch.supplierId,
          goodsReceiptItemId: null,
          refItemId: item.id,
        })),
      });
      await this.transfers.setToBatchIds(
        tx,
        items.map((item) => ({ itemId: item.id, toBatchId: destinationBatchOf(batchIdByRefItem, item.id) })),
        actorId,
      );

      // T1: phần thiếu không được biến mất khỏi sổ. Hao hụt tính cho chi nhánh NHẬN (người ký nhận): trên lô nhận ghi
      // cặp "nhập chuyển +thiếu" rồi "hao hụt −thiếu" cùng giá chốt lúc xuất — tồn lô không đổi, giá vốn bình quân của
      // lô không bị kéo lệch, báo cáo nhập–xuất–tồn hiện phần thiếu ở cột huỷ/hao hụt.
      const shortLines = received.flatMap((line) => {
        const item = allItems.find((i) => i.id === line.itemId)!;
        const short = item.quantity - line.receivedQuantity;
        if (short <= 0) return [];
        return [
          {
            itemId: item.id,
            sent: item.quantity,
            received: line.receivedQuantity,
            short,
            unitCost: shipCostOf(costs, item.id),
            batchId: destinationBatchOf(batchIdByRefItem, item.id),
            reason: line.varianceReason ?? '',
          },
        ];
      });
      if (shortLines.length) {
        await this.ledger.apply(
          ctx,
          shortLines.flatMap((line) => {
            const common = {
              batchId: line.batchId,
              unitCost: line.unitCost,
              refType: StockRefType.STOCK_TRANSFER,
              refId: id,
              refItemId: line.itemId,
              note: `Hao hụt điều chuyển ${head.code}: ${line.reason}`,
            };
            return [
              { ...common, type: StockMovementType.TRANSFER_IN, quantity: line.short },
              { ...common, type: StockMovementType.DISPOSE, quantity: -line.short },
            ];
          }),
          actorId,
        );
      }

      // Nhận thiếu: lý do bắt buộc = lý do lệch từng dòng (receivedLines đã bắt có lý do khi thiếu).
      const shortReasons = received.flatMap((line) => (line.varianceReason ? [line.varianceReason] : []));
      const base = statusAudit(head, TransferStatus.IN_TRANSIT, TransferStatus.RECEIVED);
      const receivedEntry: AuditEntry = shortReasons.length
        ? {
            event: 'TRANSFER.RECEIVED_SHORT',
            ...base,
            reason: shortReasons.join('; '),
            ...shortAudit(shortLines, allItems),
          }
        : { event: 'TRANSFER.RECEIVED', ...base };
      // Lô vừa tạo ở chi nhánh nhận có thể thừa hưởng thu hồi: ghi chung một lần với dòng của phiếu.
      await this.audit.record(tx, auditActorOf(actor), [...auditEntries, receivedEntry]);
      return this.mustFind(tx, id);
    });
  }

  /** Huỷ (chi nhánh gửi). PENDING: chỉ đổi trạng thái. IN_TRANSIT (K5): hoàn hàng về đúng lô gửi. */
  async cancel(id: string, dto: CancelTransferRequest, actor: RequestActor): Promise<TransferDetail> {
    const scope = resolveBranchScope(actor.user);
    const actorId = actor.user.userId;
    const now = new Date();

    return this.transactions.run(async (ctx) => {
      const { tx } = ctx;
      const head = await this.loadForSide(tx, id, scope, 'from');
      if (head.status !== TransferStatus.PENDING && head.status !== TransferStatus.IN_TRANSIT) {
        throw errors.wrongState(head.status);
      }
      // M5: hàng đã rời kho gửi — chi nhánh gửi không tự huỷ được (hàng có thể đã tới nơi, huỷ làm sổ kho lệch hàng
      // thật). Chỉ vai trò toàn chuỗi (ADMIN) huỷ, cho trường hợp xe quay đầu; hàng tới thì bên nhận nhận và ghi số thực.
      if (head.status === TransferStatus.IN_TRANSIT && scope.kind !== 'ALL') {
        throw permissionError(
          ErrorCode.PERMISSION_DENIED,
          'Phiếu đã xuất kho chỉ quản trị chuỗi huỷ được — hàng đã tới thì chi nhánh nhận bấm nhận và ghi số thực nhận',
        );
      }
      // Chuyển kho đã xuất (IN_TRANSIT) đã sinh sổ kho nên có thể đã gửi CSDL Dược (phiếu xuất ở bên gửi, nhập ở bên nhận).
      if (head.status === TransferStatus.IN_TRANSIT)
        await this.dqgGuard.assertNotSent(tx, StockRefType.STOCK_TRANSFER, id);
      const claimed = await this.transfers.transition(tx, id, head.status, {
        status: TransferStatus.CANCELLED,
        cancelledAt: now,
        cancelledBy: actorId,
        cancelReason: dto.reason,
        updatedAt: now,
        updatedBy: actorId,
      });
      if (!claimed) throw errors.wrongState();

      // Huỷ không kiểm chi nhánh còn hoạt động: hàng đang đi đường vẫn phải về sổ kể cả khi chi nhánh vừa ngừng.
      if (head.status === TransferStatus.IN_TRANSIT) {
        const items = await this.transfers.findItems(tx, id);
        const costs = await this.transfers.findShipCosts(tx, id);
        // K5: về ĐÚNG lô gửi (kể cả lô vừa bị khoá/thu hồi); giá vốn lô được bình quân lại với phần đang có.
        await this.intake.returnToBatches(ctx, {
          type: StockMovementType.TRANSFER_IN,
          refType: StockRefType.STOCK_TRANSFER,
          refId: id,
          actorId,
          note: 'Hoàn hàng do huỷ điều chuyển',
          lines: items.map((item) => ({
            batchId: item.batchId,
            quantity: item.quantity,
            unitCost: shipCostOf(costs, item.id),
            refItemId: item.id,
          })),
        });
      }

      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'TRANSFER.CANCELLED',
          ...statusAudit(head, head.status, TransferStatus.CANCELLED),
          reason: dto.reason,
        },
      ]);
      return this.mustFind(tx, id);
    });
  }

  /**
   * Phiếu đọc được (gửi hoặc nhận) mà thao tác sai phía → 1506: người dùng thấy phiếu này nên không giả "không tồn tại".
   * Phiếu ngoài cả hai phía → 1600.
   */
  private async loadForSide(
    tx: Prisma.TransactionClient,
    id: string,
    scope: BranchScope,
    side: 'from' | 'to',
  ): Promise<TransferHead> {
    const head = await this.transfers.findHead(tx, id, transferWhere(scope, 'either'));
    if (!head) throw errors.notFound();
    const branchId = side === 'from' ? head.fromBranchId : head.toBranchId;
    if (!isInBranchScope(scope, branchId)) throw permissionError(ErrorCode.BRANCH_ACCESS_DENIED);
    return head;
  }

  /** Lô xuất đi được: AVAILABLE và còn hạn (theo ngày giờ VN). */
  private assertBatchShippable(batch: Pick<LockedBatch, 'batchNumber' | 'status' | 'expiryDate'>, today: string) {
    if (batch.status !== BatchStatus.AVAILABLE) {
      throw inventoryError(ErrorCode.BATCH_NOT_AVAILABLE, `lô ${batch.batchNumber} đang ${batch.status}`);
    }
    if (daysBetweenDateOnly(today, toDateOnlyString(batch.expiryDate)) <= 0) {
      throw inventoryError(ErrorCode.BATCH_NOT_AVAILABLE, `lô ${batch.batchNumber} đã hết hạn`);
    }
  }

  private async assertBranchesActive(tx: Prisma.TransactionClient, ids: string[]): Promise<void> {
    const branches = await this.transfers.findBranches(tx, ids);
    if (branches.length !== new Set(ids).size) throw invalidReference('chi nhánh không tồn tại');
    if (branches.some((branch) => branch.status !== RecordStatus.ACTIVE)) {
      throw inventoryError(ErrorCode.BRANCH_INACTIVE);
    }
  }

  private async mustFind(tx: Prisma.TransactionClient, id: string): Promise<TransferDetail> {
    const transfer = await this.transfers.findDetail(id, {}, tx);
    if (!transfer) throw errors.notFound();
    return transfer;
  }
}
