import { AdjustmentType, StockMovementType, StockRefType } from '@prisma/client';

/**
 * Loại biến động HIỂN THỊ ở sổ kho: như `StockMovementType` nhưng `ADJUST` tách theo loại phiếu điều chỉnh —
 * `STOCK_TAKE` (Kiểm kho) và `INTERNAL_USE` (Xuất dùng nội bộ, phiếu `OTHER`).
 */
export const StockLedgerType = {
  IMPORT: 'IMPORT',
  SALE: 'SALE',
  TRANSFER_OUT: 'TRANSFER_OUT',
  TRANSFER_IN: 'TRANSFER_IN',
  STOCK_TAKE: 'STOCK_TAKE',
  INTERNAL_USE: 'INTERNAL_USE',
  DISPOSE: 'DISPOSE',
  RETURN_IN: 'RETURN_IN',
  RETURN_OUT: 'RETURN_OUT',
} as const;
export type StockLedgerType = (typeof StockLedgerType)[keyof typeof StockLedgerType];

/** Giá trị bộ lọc loại: thêm `ADJUST` (giữ tương thích cũ) = cả Kiểm kho lẫn Xuất dùng nội bộ. */
export const StockLedgerTypeFilter = { ...StockLedgerType, ADJUST: 'ADJUST' } as const;
export type StockLedgerTypeFilter = (typeof StockLedgerTypeFilter)[keyof typeof StockLedgerTypeFilter];

/** Nhãn tiếng Việt của loại hiển thị (FE dùng lại hoặc tự dịch). */
export const STOCK_LEDGER_TYPE_LABEL: Record<StockLedgerType, string> = {
  IMPORT: 'Nhập hàng',
  SALE: 'Bán hàng',
  TRANSFER_OUT: 'Chuyển đi',
  TRANSFER_IN: 'Nhận chuyển đến',
  STOCK_TAKE: 'Kiểm kho',
  INTERNAL_USE: 'Xuất dùng nội bộ',
  DISPOSE: 'Xuất huỷ',
  RETURN_IN: 'Khách trả hàng',
  RETURN_OUT: 'Trả hàng nhà cung cấp',
};

/** Loại hiển thị của một bút toán. `adjustmentType` chỉ cần khi `type` = ADJUST (thiếu phiếu → coi là kiểm kho). */
export function ledgerTypeOf(type: StockMovementType, adjustmentType?: AdjustmentType | null): StockLedgerType {
  if (type === 'ADJUST') return adjustmentType === 'OTHER' ? 'INTERNAL_USE' : 'STOCK_TAKE';
  return type;
}

/** Loại bút toán gốc trong sổ cho từng loại hiển thị (để lọc theo index `type`). */
export function movementTypeOf(type: StockLedgerType): StockMovementType {
  return type === 'STOCK_TAKE' || type === 'INTERNAL_USE' ? 'ADJUST' : type;
}

/**
 * Bộ lọc loại → danh sách loại hiển thị khớp. `ADJUST` → cả hai nhánh điều chỉnh; không lọc → null.
 */
export function ledgerTypesOfFilter(filter: StockLedgerTypeFilter | undefined): StockLedgerType[] | null {
  if (!filter) return null;
  if (filter === 'ADJUST') return ['STOCK_TAKE', 'INTERNAL_USE'];
  return [filter];
}

/** Loại điều chỉnh của phiếu ứng với loại hiển thị tách từ ADJUST (null = không phải loại tách). */
export function adjustmentTypeOfLedger(type: StockLedgerType): AdjustmentType | null {
  if (type === 'STOCK_TAKE') return 'STOCK_TAKE';
  if (type === 'INTERNAL_USE') return 'OTHER';
  return null;
}

/** Tiền tố nhãn chứng từ ("Phiếu nhập" + mã). */
export function documentLabelPrefix(refType: StockRefType, type: StockLedgerType): string {
  switch (refType) {
    case 'GOODS_RECEIPT':
      return 'Phiếu nhập';
    case 'ORDER':
      return type === 'RETURN_IN' ? 'Phiếu trả hàng của hoá đơn' : 'Hoá đơn';
    case 'STOCK_TRANSFER':
      return 'Phiếu chuyển hàng';
    case 'OPENING_STOCK':
      return 'Tồn đầu hàng';
    case 'STOCK_ADJUSTMENT':
      switch (type) {
        case 'STOCK_TAKE':
          return 'Phiếu kiểm kho';
        case 'INTERNAL_USE':
          return 'Phiếu xuất dùng nội bộ';
        case 'DISPOSE':
          return 'Phiếu xuất huỷ';
        case 'RETURN_OUT':
          return 'Phiếu trả hàng NCC';
        default:
          return 'Phiếu điều chỉnh';
      }
  }
}
