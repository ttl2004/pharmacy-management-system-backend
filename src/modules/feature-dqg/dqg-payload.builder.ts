import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DqgSubmissionKind, Prisma, StockMovementType, StockRefType } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { baseUnitNationalCode, dqgMappingProblem } from 'src/modules/feature-catalog/dqg-mapping/dqg-mapping.rule';
import type {
  CsdlDuocTransactionItem,
  CsdlDuocTransactionPayload,
} from 'src/providers/csdl-duoc/csdl-duoc-transaction.client';

/** Chi nhánh đang kết nối, đủ thông tin dựng phiếu. */
export interface DqgBranch {
  id: string;
  code: string;
  connectedAt: Date;
}

/** Body phiếu lưu trong hàng đợi: chưa có `practice_license_code` (sender gắn theo kết nối lúc gửi, đổi số GCN không làm đổi hash). */
export type DqgPayload = Omit<CsdlDuocTransactionPayload, 'practice_license_code'>;

/** Một phiếu dựng được từ chứng từ gốc; `payload` null = không còn dòng hợp lệ nào (SKIPPED). */
export interface DqgSlotBuild {
  slot: string;
  kind: DqgSubmissionKind;
  reason: string | null;
  referenceNumber: string;
  payload: DqgPayload | null;
  warnings: string[];
}

interface SlotDef {
  kind: DqgSubmissionKind;
  reason: string | null;
  /** +1 = hàng vào kho (phiếu nhập), -1 = hàng ra khỏi kho (phiếu xuất). */
  direction: 1 | -1;
  /** Hậu tố mã tham chiếu. */
  suffix: string;
}

const IN = DqgSubmissionKind.STOCK_IN;
const OUT = DqgSubmissionKind.STOCK_OUT;

/** Loại phiếu con của một chứng từ gốc (bảng mục 3 của thiết kế). */
const SLOTS: Record<string, SlotDef> = {
  IMPORT: { kind: IN, reason: 'supplier', direction: 1, suffix: '' },
  SALE: { kind: OUT, reason: 'sale-retail', direction: -1, suffix: '' },
  RETURN: { kind: IN, reason: 'return', direction: 1, suffix: '-TRA' },
  OUT: { kind: OUT, reason: 'other', direction: -1, suffix: '' },
  IN: { kind: IN, reason: 'other', direction: 1, suffix: '' },
  SHORT: { kind: OUT, reason: 'destroy', direction: -1, suffix: '-HAOHUT' },
  TAKE: { kind: DqgSubmissionKind.STOCK_TAKING, reason: null, direction: 1, suffix: '' },
  DISPOSE: { kind: OUT, reason: 'destroy', direction: -1, suffix: '' },
  RETURN_OUT: { kind: OUT, reason: 'return', direction: -1, suffix: '' },
  PRODUCT_OPEN: { kind: IN, reason: 'other', direction: 1, suffix: '' },
};
export const OPENING_SLOT = 'OPENING';
/** Số lô của hàng không theo lô (tồn đầu không lô). */
const NO_LOT_BATCH = 'KHONG-LO';

interface MovementRow {
  createdAt: Date;
  batchId: string;
  type: StockMovementType;
  quantity: number;
  balanceAfter: number;
  unitCost: number | null;
}

/** Chứng từ gốc đã tra: mã chứng từ + hàm xếp movement vào loại phiếu con. */
interface DocContext {
  code: string;
  slotOf: (movement: MovementRow & { branchId: string }) => string | null;
  /** Mã tham chiếu theo slot (mặc định mã chứng từ + hậu tố). */
  referenceOf?: (slot: string) => string;
  supplierCode?: string;
  noteOf: (slot: string) => string | null;
}

interface LineInput {
  batchId: string;
  quantity: number;
  /** Đơn giá (đồng); null = lấy giá nhập của lô. */
  price: number | null;
  systemQuantity?: number;
  actualQuantity?: number;
}

/** Chứng từ điều chỉnh kho: đủ cho cả dựng phiếu kiểm (đọc một lần) lẫn ngữ cảnh các loại điều chỉnh khác. */
const ADJUSTMENT_SELECT = {
  code: true,
  type: true,
  status: true,
  branchId: true,
  reason: true,
  confirmedAt: true,
  items: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      batchId: true,
      quantity: true,
      unitCost: true,
      systemQuantity: true,
      actualQuantity: true,
      bookQuantityAtConfirm: true,
    },
  },
} satisfies Prisma.StockAdjustmentSelect;
type AdjustmentDoc = Prisma.StockAdjustmentGetPayload<{ select: typeof ADJUSTMENT_SELECT }>;

const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const hashPayload = (payload: DqgPayload) => sha256(payload);

/** `YYYY-MM-DDTHH:mm:ss` giờ Việt Nam (UTC+7, không có giờ mùa hè). */
export function toVietnamDateTime(date: Date): string {
  return new Date(date.getTime() + 7 * 3_600_000).toISOString().slice(0, 19);
}
const toDateOnly = (date: Date) => date.toISOString().slice(0, 10);
const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Dựng body phiếu gửi CSDL Dược từ sổ kho `stock_movements` (+ bảng chứng từ). Không ghi gì vào DB.
 * Một chứng từ gốc `(chi nhánh, refType, refId)` cho ra một hay nhiều phiếu (mỗi `slot` một phiếu); số lượng mỗi lô là
 * tổng RÒNG các movement cùng phiếu nên chứng từ bị huỷ/đảo cho ra quantity 0.
 */
@Injectable()
export class DqgPayloadBuilder {
  constructor(private readonly prisma: PrismaService) {}

  async buildGroup(branch: DqgBranch, refType: StockRefType, refId: string): Promise<DqgSlotBuild[]> {
    const movements = await this.prisma.stockMovement.findMany({
      where: { branchId: branch.id, refType, refId, createdAt: { gte: branch.connectedAt } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        createdAt: true,
        batchId: true,
        type: true,
        quantity: true,
        balanceAfter: true,
        unitCost: true,
        branchId: true,
      },
    });
    // Phiếu kiểm dựng từ dòng phiếu (kể cả khi không sinh movement vì mọi dòng khớp).
    let adjustment: AdjustmentDoc | null = null;
    if (refType === 'STOCK_ADJUSTMENT') {
      adjustment = await this.prisma.stockAdjustment.findUnique({ where: { id: refId }, select: ADJUSTMENT_SELECT });
      if (adjustment?.type === 'STOCK_TAKE') return this.buildStockTake(branch, adjustment, movements);
    }
    if (!movements.length) return [];
    const doc = await this.loadContext(refType, refId, adjustment);
    if (!doc) return [];

    const bySlot = new Map<string, typeof movements>();
    for (const movement of movements) {
      const slot = doc.slotOf(movement);
      if (!slot) continue;
      bySlot.set(slot, [...(bySlot.get(slot) ?? []), movement]);
    }

    const builds: DqgSlotBuild[] = [];
    for (const [slot, rows] of bySlot) {
      const def = SLOTS[slot];
      const referenceNumber = doc.referenceOf ? doc.referenceOf(slot) : `${doc.code}${def.suffix}`;
      const note = doc.noteOf(slot)?.slice(0, 500);
      const emit = async (
        d: SlotDef,
        slotName: string,
        reference: string,
        lines: LineInput[],
        date: Date,
        noteText: string | null | undefined,
      ) => {
        const { items, warnings } = await this.resolveItems(lines);
        builds.push({
          slot: slotName,
          kind: d.kind,
          reason: d.reason,
          referenceNumber: reference,
          payload: items.length
            ? this.assemble(branch, d, {
                transactionDate: date,
                referenceNumber: reference,
                supplierCode: slotName === 'IMPORT' ? doc.supplierCode : undefined,
                note: noteText,
                items,
              })
            : null,
          warnings,
        });
      };

      // Ròng theo lô: dương → phiếu của slot (dòng 0 / âm bị bỏ: sandbox từ chối quantity 0, không tạo phiếu bù).
      const lines = this.netLines(rows, def.direction);
      await emit(
        def,
        slot,
        referenceNumber,
        lines.filter((line) => line.quantity > 0),
        rows[0].createdAt,
        note,
      );
    }
    return builds;
  }

  /**
   * Phiếu tồn đầu: mọi lô còn tồn tại thời điểm liên kết (tồn hiện tại trừ phát sinh từ lúc liên kết, nên không đếm
   * trùng với các phiếu sau đó). Không có dòng hợp lệ → `payload` null (đợi phiếu đầu tiên mượn một dòng).
   */
  async buildOpening(branch: DqgBranch, db: Prisma.TransactionClient = this.prisma): Promise<DqgSlotBuild> {
    const lots = await this.openingLots([branch], db);
    const { items, warnings } = await this.resolveItems(
      lots.map((lot) => ({ batchId: lot.batchId, quantity: lot.quantity, price: null })),
      db,
    );
    const referenceNumber = `TONDAU-${branch.code}`;
    return {
      slot: OPENING_SLOT,
      kind: IN,
      reason: 'opening-balance',
      referenceNumber,
      payload: items.length
        ? {
            transaction_date: toVietnamDateTime(new Date(branch.connectedAt.getTime() - 1000)),
            reason: 'opening-balance',
            reference_number: referenceNumber,
            items,
          }
        : null,
      warnings,
    };
  }

  /** Các lô còn tồn (> 0) tại thời điểm liên kết của từng chi nhánh, một câu truy vấn cho mọi chi nhánh. */
  private async openingLots(
    branches: DqgBranch[],
    db: Prisma.TransactionClient,
  ): Promise<{ branchId: string; batchId: string; quantity: number }[]> {
    if (!branches.length) return [];
    const bounds = Prisma.join(branches.map((b) => Prisma.sql`(${b.id}::uuid, ${b.connectedAt}::timestamptz)`));
    return db.$queryRaw<{ branchId: string; batchId: string; quantity: number }[]>(Prisma.sql`
      SELECT b."branchId" AS "branchId", b."id" AS "batchId", (b."quantityOnHand" - COALESCE(m."delta", 0))::int AS "quantity"
      FROM (VALUES ${bounds}) AS br("id", "connectedAt")
      JOIN "stock_batches" b ON b."branchId" = br."id" AND b."isDeleted" = false
      LEFT JOIN (
        SELECT sm."branchId", sm."batchId", SUM(sm."quantity") AS "delta"
        FROM "stock_movements" sm
        JOIN (VALUES ${bounds}) AS bb("id", "connectedAt") ON bb."id" = sm."branchId" AND sm."createdAt" >= bb."connectedAt"
        GROUP BY sm."branchId", sm."batchId"
      ) m ON m."batchId" = b."id"
      WHERE b."quantityOnHand" - COALESCE(m."delta", 0) > 0
      ORDER BY b."createdAt", b."id"`);
  }

  /** Số dòng tồn đầu hợp lệ (đủ điều kiện liên thông) theo chi nhánh nếu kết nối ngay; cùng logic với `buildOpening`. */
  async countOpeningLines(branches: DqgBranch[]): Promise<Map<string, number>> {
    const result = new Map<string, number>(branches.map((b) => [b.id, 0]));
    const lots = await this.openingLots(branches, this.prisma);
    if (!lots.length) return result;
    const { keptBatchIds } = await this.resolveItems(
      lots.map((lot) => ({ batchId: lot.batchId, quantity: lot.quantity, price: null })),
    );
    const branchOf = new Map(lots.map((lot) => [lot.batchId, lot.branchId]));
    for (const batchId of keptBatchIds) {
      const id = branchOf.get(batchId);
      if (id) result.set(id, (result.get(id) ?? 0) + 1);
    }
    return result;
  }

  /**
   * Phiếu kiểm kho (STOCK_TAKE): ĐỦ mọi dòng đã kiểm, kể cả dòng khớp (quantity 0); `quantity` = |thực tế − hệ thống|
   * (API yêu cầu quantity ≥ 0; CSDL lấy tồn theo actual_quantity). Dòng có movement ADJUST (đi trước, theo thứ tự movement): hệ thống =
   * balanceAfter − quantity của movement đầu, thực tế = balanceAfter của movement cuối, giá bình quân movement. Dòng
   * khớp (nối sau, theo thứ tự dòng phiếu): hệ thống = tồn lô lúc xác nhận (`bookQuantityAtConfirm`, phiếu cũ thì lấy
   * số lập nháp), giá = giá vốn đã chốt của dòng. Chưa xác nhận / ngoài chi nhánh / trước lúc kết nối → [].
   */
  private async buildStockTake(
    branch: DqgBranch,
    adjustment: AdjustmentDoc,
    movements: MovementRow[],
  ): Promise<DqgSlotBuild[]> {
    const { confirmedAt } = adjustment;
    if (adjustment.branchId !== branch.id || adjustment.status !== 'CONFIRMED' || !confirmedAt) return [];
    // Có movement thì mốc kết nối đã lọc ở truy vấn movement; phiếu khớp hết không có movement → xét theo confirmedAt.
    if (!movements.length && confirmedAt < branch.connectedAt) return [];

    const def = SLOTS.TAKE;
    const warnings: string[] = [];
    const lines: LineInput[] = [];
    const moved = new Map<string, MovementRow[]>();
    for (const row of movements) moved.set(row.batchId, [...(moved.get(row.batchId) ?? []), row]);
    const priceOf = new Map(this.netLines(movements, 1).map((line) => [line.batchId, line.price]));
    for (const [batchId, rows] of moved) {
      const system = rows[0].balanceAfter - rows[0].quantity;
      const actual = rows[rows.length - 1].balanceAfter;
      lines.push({
        batchId,
        quantity: Math.abs(actual - system),
        price: priceOf.get(batchId) ?? null,
        systemQuantity: system,
        actualQuantity: actual,
      });
    }
    for (const item of adjustment.items) {
      if (moved.has(item.batchId)) continue;
      const system = item.bookQuantityAtConfirm ?? item.systemQuantity;
      if (system === null || item.actualQuantity === null) {
        warnings.push(`Lô ${item.batchId}: thiếu tồn hệ thống / tồn thực tế nên không gửi dòng này`);
        continue;
      }
      const actual = system + item.quantity;
      lines.push({
        batchId: item.batchId,
        quantity: Math.abs(actual - system),
        price: item.unitCost,
        systemQuantity: system,
        actualQuantity: actual,
      });
    }
    const resolved = await this.resolveItems(lines);
    return [
      {
        slot: 'TAKE',
        kind: def.kind,
        reason: def.reason,
        referenceNumber: adjustment.code,
        payload: resolved.items.length
          ? this.assemble(branch, def, {
              transactionDate: movements[0]?.createdAt ?? confirmedAt,
              referenceNumber: adjustment.code,
              note: adjustment.reason?.slice(0, 500),
              items: resolved.items,
            })
          : null,
        warnings: [...warnings, ...resolved.warnings],
      },
    ];
  }

  /** Tổng ròng theo lô (theo chiều của phiếu, có thể âm hoặc 0), giá = bình quân gia quyền các movement có giá vốn. */
  private netLines(rows: MovementRow[], direction: 1 | -1): LineInput[] {
    const byBatch = new Map<string, { net: number; value: number; weight: number }>();
    for (const row of rows) {
      const acc = byBatch.get(row.batchId) ?? { net: 0, value: 0, weight: 0 };
      acc.net += direction * row.quantity;
      if (row.unitCost !== null) {
        acc.value += row.unitCost * Math.abs(row.quantity);
        acc.weight += Math.abs(row.quantity);
      }
      byBatch.set(row.batchId, acc);
    }
    return [...byBatch].map(([batchId, acc]) => ({
      batchId,
      quantity: acc.net,
      price: acc.weight ? round2(acc.value / acc.weight) : null,
    }));
  }

  private assemble(
    branch: DqgBranch,
    def: SlotDef,
    data: {
      transactionDate: Date;
      referenceNumber: string;
      supplierCode?: string;
      note?: string | null;
      items: CsdlDuocTransactionItem[];
    },
  ): DqgPayload {
    return {
      transaction_date: toVietnamDateTime(data.transactionDate),
      ...(def.reason ? { reason: def.reason } : {}),
      ...(data.supplierCode ? { supplier_id: data.supplierCode } : {}),
      reference_number: data.referenceNumber,
      ...(data.note ? { note: data.note } : {}),
      items: data.items,
    };
  }

  /**
   * Dòng phiếu: hàng DRUG gắn thuốc DQG, `unit_id` = mã quốc gia của đơn vị cơ bản và phải thuộc quy cách đóng gói của
   * thuốc (luật R08 của CSDL Dược). Dòng không đạt bị bỏ và ghi vào `warnings`.
   */
  private async resolveItems(
    lines: LineInput[],
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<{ items: CsdlDuocTransactionItem[]; warnings: string[]; keptBatchIds: string[] }> {
    if (!lines.length) return { items: [], warnings: [], keptBatchIds: [] };
    const batches = await db.stockBatch.findMany({
      where: { id: { in: lines.map((line) => line.batchId) } },
      select: {
        id: true,
        batchNumber: true,
        expiryDate: true,
        importPrice: true,
        product: {
          select: {
            code: true,
            type: true,
            trackBatches: true,
            drug: {
              select: { code: true, source: true, packagings: { select: { nationalUnitCode: true } } },
            },
            units: {
              where: { isBaseUnit: true, isDeleted: false },
              select: { isBaseUnit: true, nationalUnitCode: true, unit: { select: { nationalUnitCode: true } } },
              orderBy: [{ conversionRate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
              take: 1,
            },
          },
        },
      },
    });
    const batchById = new Map(batches.map((batch) => [batch.id, batch]));

    const items: CsdlDuocTransactionItem[] = [];
    const keptBatchIds: string[] = [];
    const warnings: string[] = [];
    for (const line of lines) {
      const batch = batchById.get(line.batchId);
      if (!batch) {
        warnings.push(`Không tìm thấy lô ${line.batchId} nên không gửi dòng này`);
        continue;
      }
      const { product } = batch;
      const label = product.code;
      // Thứ tự kiểm tra: loại hàng trước (hàng hoá không phải thuốc thì chuyện lô không còn ý nghĩa), rồi mới tới lô.
      const drug = product.drug;
      if (product.type !== 'DRUG' || !drug) {
        warnings.push(`${label}: không phải thuốc nên không gửi lên CSDL Dược`);
        continue;
      }
      if (drug.source !== 'DQG') {
        warnings.push(`${label}: thuốc tự thêm, không có trong danh mục CSDL Dược nên không gửi`);
        continue;
      }
      if (!product.trackBatches || batch.batchNumber === NO_LOT_BATCH) {
        warnings.push(`${label}: thuốc chưa quản lý theo lô, CSDL Dược bắt buộc có số lô nên không gửi`);
        continue;
      }
      if (drug.code.length > 20) {
        warnings.push(`${label}: mã thuốc "${drug.code}" dài quá 20 ký tự nên không gửi`);
        continue;
      }
      // Cùng định nghĩa "ghép mã đầy đủ" với màn Ghép mã thuốc và số đếm ở màn kết nối (dqg-mapping.rule.ts).
      const unitId = baseUnitNationalCode(product.units);
      const problem = dqgMappingProblem({
        source: drug.source,
        baseUnitCode: unitId,
        packagingCodes: drug.packagings.map((packaging) => packaging.nationalUnitCode),
      });
      if (problem === 'MISSING_UNIT_CODE' || !unitId) {
        warnings.push(`${label}: đơn vị cơ bản chưa ghép mã đơn vị quốc gia nên không gửi`);
        continue;
      }
      if (problem === 'UNIT_NOT_IN_PACKAGING') {
        warnings.push(`${label}: đơn vị ${unitId} không thuộc quy cách đóng gói của thuốc ${drug.code} nên không gửi`);
        continue;
      }
      keptBatchIds.push(line.batchId);
      items.push({
        drug_id: drug.code,
        unit_id: unitId,
        quantity: line.quantity,
        batch_no: batch.batchNumber,
        expiry_date: toDateOnly(batch.expiryDate),
        price: round2(line.price ?? batch.importPrice),
        ...(line.systemQuantity !== undefined ? { system_quantity: line.systemQuantity } : {}),
        ...(line.actualQuantity !== undefined ? { actual_quantity: line.actualQuantity } : {}),
      });
    }
    return { items, warnings, keptBatchIds };
  }

  /** Tra chứng từ gốc để biết mã, loại phiếu con của từng movement, ghi chú. Không có chứng từ → null. */
  private async loadContext(
    refType: StockRefType,
    refId: string,
    adjustmentDoc: AdjustmentDoc | null = null,
  ): Promise<DocContext | null> {
    switch (refType) {
      case 'GOODS_RECEIPT': {
        const receipt = await this.prisma.goodsReceipt.findUnique({
          where: { id: refId },
          select: { code: true, supplier: { select: { code: true } } },
        });
        if (!receipt) return null;
        return {
          code: receipt.code,
          supplierCode: receipt.supplier.code,
          slotOf: (m) => (m.type === 'IMPORT' ? 'IMPORT' : null),
          noteOf: () => null,
        };
      }
      case 'ORDER': {
        const order = await this.prisma.order.findUnique({ where: { id: refId }, select: { code: true } });
        if (!order) return null;
        return {
          code: order.code,
          slotOf: (m) => (m.type === 'SALE' ? 'SALE' : m.type === 'RETURN_IN' ? 'RETURN' : null),
          noteOf: () => null,
        };
      }
      case 'STOCK_TRANSFER': {
        const transfer = await this.prisma.stockTransfer.findUnique({
          where: { id: refId },
          select: {
            code: true,
            fromBranchId: true,
            fromBranch: { select: { name: true } },
            toBranch: { select: { name: true } },
          },
        });
        if (!transfer) return null;
        return {
          code: transfer.code,
          // Nhận hàng ở chi nhánh gửi là hoàn hàng do huỷ: trừ ngược vào phiếu xuất của chính chi nhánh đó.
          slotOf: (m) => {
            if (m.type === 'TRANSFER_OUT') return 'OUT';
            if (m.type === 'TRANSFER_IN') return m.branchId === transfer.fromBranchId ? 'OUT' : 'IN';
            if (m.type === 'DISPOSE') return 'SHORT';
            return null;
          },
          referenceOf: (slot) => (slot === 'IN' ? `${transfer.code}-NHAN` : `${transfer.code}${SLOTS[slot].suffix}`),
          noteOf: (slot) =>
            slot === 'OUT'
              ? `Điều chuyển đến ${transfer.toBranch.name}`
              : slot === 'IN'
                ? `Điều chuyển từ ${transfer.fromBranch.name}`
                : `Hao hụt điều chuyển ${transfer.code}`,
        };
      }
      case 'STOCK_ADJUSTMENT': {
        const adjustment =
          adjustmentDoc ??
          (await this.prisma.stockAdjustment.findUnique({ where: { id: refId }, select: ADJUSTMENT_SELECT }));
        if (!adjustment) return null;
        const signOfBatch = new Map(adjustment.items.map((item) => [item.batchId, item.quantity]));
        const ADJUST_SLOT = { STOCK_TAKE: 'TAKE', DISPOSE: 'DISPOSE', RETURN_TO_SUPPLIER: 'RETURN_OUT' } as const;
        return {
          code: adjustment.code,
          slotOf: (m) => {
            if (adjustment.type !== 'OTHER') return ADJUST_SLOT[adjustment.type];
            // Điều chỉnh khác: hướng theo dòng phiếu (không theo từng movement) để bút toán huỷ trừ đúng vào phiếu cũ.
            return (signOfBatch.get(m.batchId) ?? m.quantity) < 0 ? 'OUT' : 'IN';
          },
          referenceOf: (slot) => `${adjustment.code}${slot === 'IN' ? '-NHAP' : SLOTS[slot].suffix}`,
          noteOf: () => adjustment.reason,
        };
      }
      case 'OPENING_STOCK': {
        // refId là id sản phẩm: mã tham chiếu theo mã hàng.
        const product = await this.prisma.product.findUnique({ where: { id: refId }, select: { code: true } });
        if (!product) return null;
        return {
          code: product.code,
          slotOf: (m) => (m.type === 'IMPORT' ? 'PRODUCT_OPEN' : null),
          referenceOf: () => `NHAPTON-${product.code}`,
          noteOf: () => 'Nhập tồn đầu hàng hoá',
        };
      }
      default:
        return null;
    }
  }
}
