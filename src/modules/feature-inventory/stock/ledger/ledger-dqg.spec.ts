import type { DqgSubmissionStatus, StockRefType } from '@prisma/client';
import {
  dqgSlotsOfGroup,
  dqgSummaryByGroup,
  ledgerDqgStateOf,
  slotOfMovement,
  summarizeLedgerDqg,
  type LedgerDqgSubmissionRow,
} from './ledger-dqg';

const sub = (status: DqgSubmissionStatus, dirty = false) => ({ status, dirty });

describe('summarizeLedgerDqg — gộp các lượt gửi của một phiếu', () => {
  it('không có lượt nào → null (chi nhánh chưa liên thông)', () => {
    expect(summarizeLedgerDqg([])).toBeNull();
  });

  it('mọi lượt COMPLETED → SENT x/x', () => {
    expect(summarizeLedgerDqg([sub('COMPLETED'), sub('COMPLETED')])).toEqual({ status: 'SENT', sent: 2, total: 2 });
  });

  it('ưu tiên Lỗi > Đang gửi > Chưa gửi > Đã gửi', () => {
    expect(summarizeLedgerDqg([sub('COMPLETED'), sub('REJECTED'), sub('PENDING')])).toEqual({
      status: 'ERROR',
      sent: 1,
      total: 3,
    });
    expect(summarizeLedgerDqg([sub('COMPLETED'), sub('SENDING'), sub('PENDING')])?.status).toBe('SENDING');
    expect(summarizeLedgerDqg([sub('COMPLETED'), sub('PENDING')])).toEqual({ status: 'PENDING', sent: 1, total: 2 });
  });

  it.each(['REJECTED', 'ERROR', 'FAILED'] as const)('%s là Lỗi', (status) => {
    expect(summarizeLedgerDqg([sub(status)])?.status).toBe('ERROR');
  });

  it('ACCEPTED (CSDL đã nhận, chờ kết quả) là Đang gửi, chưa tính là đã gửi', () => {
    expect(summarizeLedgerDqg([sub('ACCEPTED')])).toEqual({ status: 'SENDING', sent: 0, total: 1 });
  });

  it('dirty (chứng từ đổi, sẽ gửi lại) → Chưa gửi dù đã COMPLETED; dirty không hạ Lỗi/Đang gửi', () => {
    expect(summarizeLedgerDqg([sub('COMPLETED', true)])).toEqual({ status: 'PENDING', sent: 1, total: 1 });
    expect(summarizeLedgerDqg([sub('SENDING', true)])?.status).toBe('SENDING');
    expect(summarizeLedgerDqg([sub('ERROR', true)])?.status).toBe('ERROR');
  });

  it('mọi lượt SKIPPED → Ngoài phạm vi; lượt SKIPPED lẫn lượt khác không tính vào tổng', () => {
    expect(summarizeLedgerDqg([sub('SKIPPED'), sub('SKIPPED')])).toEqual({ status: 'OUT_OF_SCOPE', sent: 0, total: 0 });
    expect(summarizeLedgerDqg([sub('SKIPPED'), sub('COMPLETED')])).toEqual({ status: 'SENT', sent: 1, total: 1 });
  });

  it('gửi lại thành công: lượt cũ lỗi đã thành COMPLETED → SENT', () => {
    expect(summarizeLedgerDqg([sub('COMPLETED')])?.status).toBe('SENT');
  });
});

describe('dqgSlotsOfGroup', () => {
  it('bán và khách trả có slot riêng', () => {
    expect(dqgSlotsOfGroup('ORDER', 'SALE')).toEqual(['SALE']);
    expect(dqgSlotsOfGroup('ORDER', 'RETURN_IN')).toEqual(['RETURN']);
  });
  it('chuyển kho: đi = OUT, đến = IN, hao hụt = SHORT; kiểm kho = TAKE', () => {
    expect(dqgSlotsOfGroup('STOCK_TRANSFER', 'TRANSFER_OUT')).toEqual(['OUT']);
    expect(dqgSlotsOfGroup('STOCK_TRANSFER', 'TRANSFER_IN')).toContain('IN');
    expect(dqgSlotsOfGroup('STOCK_TRANSFER', 'DISPOSE')).toEqual(['SHORT']);
    expect(dqgSlotsOfGroup('STOCK_ADJUSTMENT', 'STOCK_TAKE')).toEqual(['TAKE']);
  });
  it('tổ hợp không có liên thông → rỗng', () => {
    expect(dqgSlotsOfGroup('ORDER', 'IMPORT')).toEqual([]);
  });
});

describe('dqgSummaryByGroup — gán lượt gửi đúng nhóm', () => {
  const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const DOC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const g = (branchId: string, refType: StockRefType, type: Parameters<typeof dqgSlotsOfGroup>[1]) => ({
    key: `${branchId}|${refType}|${DOC}|${type}`,
    branchId,
    refType,
    refId: DOC,
    type,
    at: new Date('2026-12-02T00:00:00Z'),
  });
  const connections = new Map([
    [A, { connectedAt: new Date('2026-12-01T00:00:00Z'), disconnectedAt: null }],
    [B, { connectedAt: new Date('2026-12-01T00:00:00Z'), disconnectedAt: null }],
  ]);
  const row = (
    branchId: string,
    refType: StockRefType,
    slot: string,
    status: DqgSubmissionStatus,
  ): LedgerDqgSubmissionRow => ({
    branchId,
    refType,
    refId: DOC,
    slot,
    status,
    dirty: false,
  });

  it('bán và trả cùng mã đơn: lượt -TRA chỉ thuộc nhóm Khách trả', () => {
    const sale = g(A, 'ORDER', 'SALE');
    const ret = g(A, 'ORDER', 'RETURN_IN');
    const map = dqgSummaryByGroup(
      [sale, ret],
      [row(A, 'ORDER', 'SALE', 'COMPLETED'), row(A, 'ORDER', 'RETURN', 'ERROR')],
      connections,
    );
    expect(map.get(sale.key)).toEqual({ status: 'SENT', sent: 1, total: 1 });
    expect(map.get(ret.key)).toEqual({ status: 'ERROR', sent: 0, total: 1 });
  });

  it('chuyển kho 2 chi nhánh: mỗi chi nhánh chỉ thấy lượt của mình', () => {
    const out = g(A, 'STOCK_TRANSFER', 'TRANSFER_OUT');
    const inn = g(B, 'STOCK_TRANSFER', 'TRANSFER_IN');
    const map = dqgSummaryByGroup(
      [out, inn],
      [row(A, 'STOCK_TRANSFER', 'OUT', 'COMPLETED'), row(B, 'STOCK_TRANSFER', 'IN', 'PENDING')],
      connections,
    );
    expect(map.get(out.key)?.status).toBe('SENT');
    expect(map.get(inn.key)?.status).toBe('PENDING');
  });

  it('hao hụt chuyển kho (-HAOHUT) thuộc nhóm DISPOSE, không lẫn vào chuyển đi', () => {
    const out = g(A, 'STOCK_TRANSFER', 'TRANSFER_OUT');
    const short = g(A, 'STOCK_TRANSFER', 'DISPOSE');
    const map = dqgSummaryByGroup(
      [out, short],
      [row(A, 'STOCK_TRANSFER', 'OUT', 'COMPLETED'), row(A, 'STOCK_TRANSFER', 'SHORT', 'REJECTED')],
      connections,
    );
    expect(map.get(out.key)?.status).toBe('SENT');
    expect(map.get(short.key)?.status).toBe('ERROR');
  });

  it('lượt không có refId (tồn đầu) bị bỏ qua: nhóm vẫn chờ quét (PENDING)', () => {
    const take = g(A, 'STOCK_ADJUSTMENT', 'STOCK_TAKE');
    const opening = { ...row(A, 'STOCK_ADJUSTMENT', 'OPENING', 'COMPLETED'), refType: null, refId: null };
    expect(dqgSummaryByGroup([take], [opening], connections).get(take.key)).toEqual({
      status: 'PENDING',
      sent: 0,
      total: 1,
    });
  });
});

describe('ledgerDqgStateOf — danh sách thống nhất với chi tiết', () => {
  const connected = { connectedAt: new Date('2026-12-01T00:00:00Z'), disconnectedAt: null };
  const disconnected = {
    connectedAt: new Date('2026-12-01T00:00:00Z'),
    disconnectedAt: new Date('2026-12-05T00:00:00Z'),
  };
  const AFTER = new Date('2026-12-02T00:00:00Z');
  const BEFORE = new Date('2026-11-30T00:00:00Z');
  const base = { refType: 'GOODS_RECEIPT' as StockRefType, type: 'IMPORT' as const };

  it('chi nhánh chưa từng kết nối → null; loại không có liên thông → null', () => {
    expect(ledgerDqgStateOf({ ...base, at: AFTER, connection: undefined, submissions: [] })).toBeNull();
    expect(
      ledgerDqgStateOf({ refType: 'ORDER', type: 'IMPORT', at: AFTER, connection: connected, submissions: [] }),
    ).toBeNull();
  });

  it('nhóm trước lúc kết nối, chưa có lượt → BEFORE_CONNECTION', () => {
    expect(ledgerDqgStateOf({ ...base, at: BEFORE, connection: connected, submissions: [] })).toEqual({
      status: 'BEFORE_CONNECTION',
      sent: 0,
      total: 0,
    });
  });

  it('đang kết nối, sau lúc kết nối, chưa có lượt → PENDING (bộ quét chờ)', () => {
    expect(ledgerDqgStateOf({ ...base, at: AFTER, connection: connected, submissions: [] })?.status).toBe('PENDING');
  });

  it('đã ngắt kết nối: lượt chưa xong → DISCONNECTED; COMPLETED vẫn SENT; lỗi vẫn ERROR; chưa có lượt → DISCONNECTED', () => {
    const at = AFTER;
    const st = (status: DqgSubmissionStatus) =>
      ledgerDqgStateOf({ ...base, at, connection: disconnected, submissions: [{ status, dirty: false }] })?.status;
    expect(st('PENDING')).toBe('DISCONNECTED');
    expect(st('SENDING')).toBe('DISCONNECTED');
    expect(st('COMPLETED')).toBe('SENT');
    expect(st('REJECTED')).toBe('ERROR');
    expect(ledgerDqgStateOf({ ...base, at, connection: disconnected, submissions: [] })?.status).toBe('DISCONNECTED');
    expect(
      ledgerDqgStateOf({ ...base, at, connection: disconnected, submissions: [{ status: 'COMPLETED', dirty: true }] })
        ?.status,
    ).toBe('DISCONNECTED');
  });

  it('có lượt gửi thì dùng lượt (kể cả nhóm nằm sát mốc kết nối)', () => {
    expect(
      ledgerDqgStateOf({
        ...base,
        at: BEFORE,
        connection: connected,
        submissions: [{ status: 'COMPLETED', dirty: false }],
      })?.status,
    ).toBe('SENT');
  });
});

describe('slotOfMovement — xếp slot đúng như builder', () => {
  const m = { quantity: -1, branchId: 'A' };
  it('chuyển kho: nhận hàng ở chi nhánh gửi (hoàn do huỷ) vào slot OUT; chi nhánh nhận vào IN', () => {
    expect(slotOfMovement({ ...m, refType: 'STOCK_TRANSFER', type: 'TRANSFER_OUT', transferFromBranchId: 'A' })).toBe(
      'OUT',
    );
    expect(slotOfMovement({ ...m, refType: 'STOCK_TRANSFER', type: 'TRANSFER_IN', transferFromBranchId: 'A' })).toBe(
      'OUT',
    );
    expect(
      slotOfMovement({
        ...m,
        branchId: 'B',
        refType: 'STOCK_TRANSFER',
        type: 'TRANSFER_IN',
        transferFromBranchId: 'A',
      }),
    ).toBe('IN');
    expect(slotOfMovement({ ...m, refType: 'STOCK_TRANSFER', type: 'DISPOSE', transferFromBranchId: 'A' })).toBe(
      'SHORT',
    );
  });
  it('điều chỉnh: theo loại phiếu; OTHER theo dấu dòng phiếu rồi tới bút toán', () => {
    const adj = { ...m, refType: 'STOCK_ADJUSTMENT' as StockRefType, type: 'ADJUST' as const };
    expect(slotOfMovement({ ...adj, adjustmentType: 'STOCK_TAKE' })).toBe('TAKE');
    expect(slotOfMovement({ ...adj, adjustmentType: null })).toBe('TAKE');
    expect(slotOfMovement({ ...adj, adjustmentType: 'OTHER', itemQuantity: 5 })).toBe('IN');
    expect(slotOfMovement({ ...adj, adjustmentType: 'OTHER', quantity: -2 })).toBe('OUT');
    expect(slotOfMovement({ ...adj, type: 'DISPOSE', adjustmentType: 'DISPOSE' })).toBe('DISPOSE');
    expect(slotOfMovement({ ...adj, type: 'RETURN_OUT', adjustmentType: 'RETURN_TO_SUPPLIER' })).toBe('RETURN_OUT');
  });
  it('loại khác', () => {
    expect(slotOfMovement({ ...m, refType: 'ORDER', type: 'RETURN_IN' })).toBe('RETURN');
    expect(slotOfMovement({ ...m, refType: 'ORDER', type: 'IMPORT' })).toBeNull();
    expect(slotOfMovement({ ...m, refType: 'OPENING_STOCK', type: 'IMPORT' })).toBe('PRODUCT_OPEN');
  });
});
