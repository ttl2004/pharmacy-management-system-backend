import type { BatchStatus } from '@prisma/client';
import { toDateOnlyString } from 'src/common/utils/date-only.util';
import type { StockBatchView } from '../../feature-inventory/stock/stock-query.service';

export interface StockLot {
  /** Chỉ có khi xem cả chuỗi. */
  branch?: string;
  lotNumber: string;
  expiryDate: string;
  quantity: number;
  status: BatchStatus;
  isExpired: boolean;
  isSellable: boolean;
}

export interface StockSummary {
  productId: string;
  name: string;
  unit: string;
  /** Tổng số lượng còn trong kho, mọi trạng thái lô (kể cả hết hạn, cách ly, thu hồi). */
  tonThucTe: number;
  /** Lô AVAILABLE còn hạn, trừ phần đã giữ. */
  coTheBan: number;
  lots: StockLot[];
  /** Số lô còn hàng không được liệt kê. */
  conThem: number;
}

/** Gộp dòng tồn theo chi nhánh (tổng tính trên mọi lô) với trang lô FEFO thành kết quả công cụ. */
export function summarizeStockLots(input: {
  product: { id: string; name: string; unit: string };
  totals: { onHand: number; sellable: number }[];
  batches: StockBatchView[];
  totalBatches: number;
  wholeChain: boolean;
}): StockSummary {
  const sum = (pick: (row: { onHand: number; sellable: number }) => number) =>
    input.totals.reduce((total, row) => total + pick(row), 0);
  return {
    productId: input.product.id,
    name: input.product.name,
    unit: input.product.unit,
    tonThucTe: sum((row) => row.onHand),
    coTheBan: sum((row) => row.sellable),
    lots: input.batches.map((batch) => ({
      ...(input.wholeChain ? { branch: batch.branch.name } : {}),
      lotNumber: batch.batchNumber,
      expiryDate: toDateOnlyString(batch.expiryDate),
      quantity: batch.quantityOnHand,
      status: batch.status,
      isExpired: batch.isExpired,
      isSellable: batch.isSellable,
    })),
    conThem: Math.max(0, input.totalBatches - input.batches.length),
  };
}
