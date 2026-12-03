import {
  adjustmentTypeOfLedger,
  ledgerTypeOf,
  ledgerTypesOfFilter,
  movementTypeOf,
  StockLedgerType,
  STOCK_LEDGER_TYPE_LABEL,
} from './ledger-type';

describe('loại biến động hiển thị', () => {
  it('ADJUST tách theo loại phiếu: kiểm kho / xuất dùng nội bộ', () => {
    expect(ledgerTypeOf('ADJUST', 'STOCK_TAKE')).toBe('STOCK_TAKE');
    expect(ledgerTypeOf('ADJUST', 'OTHER')).toBe('INTERNAL_USE');
    expect(ledgerTypeOf('ADJUST', null)).toBe('STOCK_TAKE');
  });

  it('loại khác giữ nguyên, kể cả khi phiếu là OTHER/DISPOSE', () => {
    expect(ledgerTypeOf('DISPOSE', 'DISPOSE')).toBe('DISPOSE');
    expect(ledgerTypeOf('SALE')).toBe('SALE');
    expect(ledgerTypeOf('RETURN_IN')).toBe('RETURN_IN');
  });

  it('bộ lọc ADJUST cũ = cả hai loại tách; loại mới = chính nó; không lọc = null', () => {
    expect(ledgerTypesOfFilter('ADJUST')).toEqual(['STOCK_TAKE', 'INTERNAL_USE']);
    expect(ledgerTypesOfFilter('STOCK_TAKE')).toEqual(['STOCK_TAKE']);
    expect(ledgerTypesOfFilter('SALE')).toEqual(['SALE']);
    expect(ledgerTypesOfFilter(undefined)).toBeNull();
  });

  it('ánh xạ ngược về loại bút toán gốc và loại phiếu', () => {
    expect(movementTypeOf('STOCK_TAKE')).toBe('ADJUST');
    expect(movementTypeOf('INTERNAL_USE')).toBe('ADJUST');
    expect(movementTypeOf('IMPORT')).toBe('IMPORT');
    expect(adjustmentTypeOfLedger('STOCK_TAKE')).toBe('STOCK_TAKE');
    expect(adjustmentTypeOfLedger('INTERNAL_USE')).toBe('OTHER');
    expect(adjustmentTypeOfLedger('SALE')).toBeNull();
  });

  it('mọi loại hiển thị đều có nhãn', () => {
    for (const type of Object.values(StockLedgerType)) expect(STOCK_LEDGER_TYPE_LABEL[type]).toBeTruthy();
  });
});
