import {
  adjustmentTypeOfLedger,
  isReversalMovement,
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

describe('isReversalMovement — bút toán đảo do huỷ chứng từ', () => {
  const base = { branchId: 'b0', note: null, transferFromBranchId: null } as const;
  it('phiếu nhập: chỉ IMPORT âm của phiếu đã huỷ', () => {
    const m = { ...base, refType: 'GOODS_RECEIPT', type: 'IMPORT', docCancelled: true } as const;
    expect(isReversalMovement({ ...m, quantity: -5 })).toBe(true);
    expect(isReversalMovement({ ...m, quantity: 5 })).toBe(false);
    expect(isReversalMovement({ ...m, quantity: -5, docCancelled: false })).toBe(false);
  });
  it('hoá đơn: RETURN_IN của hoá đơn đã huỷ; SALE thì không', () => {
    const m = { ...base, refType: 'ORDER', quantity: 1, docCancelled: true } as const;
    expect(isReversalMovement({ ...m, type: 'RETURN_IN' })).toBe(true);
    expect(isReversalMovement({ ...m, type: 'SALE' })).toBe(false);
  });
  it('chuyển kho huỷ: TRANSFER_IN tại chi nhánh gửi là đảo, tại chi nhánh nhận thì không', () => {
    const m = { ...base, refType: 'STOCK_TRANSFER', type: 'TRANSFER_IN', quantity: 1, docCancelled: true } as const;
    expect(isReversalMovement({ ...m, transferFromBranchId: 'b0' })).toBe(true);
    expect(isReversalMovement({ ...m, transferFromBranchId: 'b1' })).toBe(false);
    expect(isReversalMovement({ ...m, type: 'TRANSFER_OUT', transferFromBranchId: 'b0' })).toBe(false);
  });
  it('phiếu điều chỉnh: nhận theo ghi chú "Huỷ phiếu:"', () => {
    const m = { ...base, refType: 'STOCK_ADJUSTMENT', type: 'DISPOSE', quantity: 3, docCancelled: true } as const;
    expect(isReversalMovement({ ...m, note: 'Huỷ phiếu: nhầm' })).toBe(true);
    expect(isReversalMovement({ ...m, note: 'Xuất huỷ hết hạn' })).toBe(false);
    // Bút toán gốc có lý do người dùng gõ trùng tiền tố nhưng ghi trước lúc huỷ → không phải đảo.
    const cancelledAt = new Date('2026-12-03T10:00:00Z');
    const note = 'Huỷ phiếu: gõ tay';
    expect(isReversalMovement({ ...m, note, cancelledAt, at: new Date('2026-12-03T09:00:00Z') })).toBe(false);
    expect(isReversalMovement({ ...m, note, cancelledAt, at: new Date('2026-12-03T10:00:00Z') })).toBe(true);
    expect(isReversalMovement({ ...m, note, cancelledAt, at: new Date('2026-12-03T09:59:59.500Z') })).toBe(true);
  });
  it('tồn đầu hàng không bao giờ là đảo', () => {
    expect(
      isReversalMovement({ ...base, refType: 'OPENING_STOCK', type: 'IMPORT', quantity: -1, docCancelled: true }),
    ).toBe(false);
  });
});
