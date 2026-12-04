import type { DqgLineInput } from '../../../feature-dqg/dqg-line.rule';
import { evaluateLedgerDqgLines, type LedgerDqgLineInput } from './ledger-dqg-line';
import type { LedgerDocSubmission } from './stock-ledger-documents.repository';

const T0 = new Date('2026-12-01T00:00:00Z');
const AFTER = new Date('2026-12-02T00:00:00Z');
const BEFORE = new Date('2026-11-30T00:00:00Z');

const goodLine = (): DqgLineInput => ({
  productType: 'DRUG',
  trackBatches: true,
  batchNumber: 'LO-1',
  drug: { code: 'VD-1', source: 'DQG', packagings: [{ nationalUnitCode: 'VIEN' }] },
  units: [{ isBaseUnit: true, nationalUnitCode: 'VIEN', unit: { nationalUnitCode: null } }],
});
const row = (
  key: string,
  batchId: string,
  at: Date | null,
  quantity: number,
  slot: string,
  line = goodLine(),
  extra: Partial<LedgerDqgLineInput> = {},
): LedgerDqgLineInput => ({ key, batchId, at, quantity, slot, line, expiryDate: '2030-01-01', ...extra });
const sub = (
  status: LedgerDocSubmission['status'],
  items: LedgerDocSubmission['items'],
  slot: string,
): [string, LedgerDocSubmission] => [slot, { slot, status, dirty: false, items }];

describe('evaluateLedgerDqgLines — dữ liệu hiện tại (basis CURRENT)', () => {
  it('thuốc hợp lệ sau lúc kết nối → sent', () => {
    const out = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IMPORT')]);
    expect(out.get('a')).toEqual({
      sent: true,
      reason: null,
      reasonText: null,
      basis: 'CURRENT',
      slotStatus: 'PENDING',
    });
  });

  it('hàng hoá → NOT_DRUG kèm câu tiếng Việt', () => {
    const goods = { ...goodLine(), productType: 'GOODS', drug: null };
    const out = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IMPORT', goods)]);
    expect(out.get('a')).toMatchObject({ sent: false, reason: 'NOT_DRUG', basis: 'CURRENT' });
    expect(out.get('a')?.reasonText).toContain('không phải thuốc');
  });

  it('thuốc CSDL chưa có quy cách → NO_PACKAGING kèm câu giải thích', () => {
    const noPack = goodLine();
    noPack.drug!.packagings = [];
    const out = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IMPORT', noPack)]);
    expect(out.get('a')).toMatchObject({ sent: false, reason: 'NO_PACKAGING', basis: 'CURRENT' });
    expect(out.get('a')?.reasonText).toContain('chưa có quy cách đóng gói');
  });

  it('bút toán trước lúc kết nối → BEFORE_CONNECTION', () => {
    expect(evaluateLedgerDqgLines(T0, [row('a', 'b1', BEFORE, 10, 'IMPORT')]).get('a')?.reason).toBe(
      'BEFORE_CONNECTION',
    );
  });

  it('phiếu xuất: bán rồi bù về 0 → NET_ZERO cho cả lô; lô khác vẫn gửi', () => {
    const out = evaluateLedgerDqgLines(T0, [
      row('a', 'b1', AFTER, -5, 'SALE'),
      row('b', 'b1', AFTER, 5, 'SALE'),
      row('c', 'b2', AFTER, -3, 'SALE'),
    ]);
    expect(out.get('a')?.reason).toBe('NET_ZERO');
    expect(out.get('b')?.reason).toBe('NET_ZERO');
    expect(out.get('c')?.sent).toBe(true);
  });

  it('chuyển kho huỷ: ròng slot OUT gộp cả bút toán đi lẫn hoàn (extraRows) → cả hai không gửi', () => {
    const out = evaluateLedgerDqgLines(T0, [row('out', 'b1', AFTER, -5, 'OUT')], {
      extraRows: [{ batchId: 'b1', at: AFTER, quantity: 5, slot: 'OUT' }],
    });
    expect(out.get('out')?.reason).toBe('NET_ZERO');
    // Không có bút toán hoàn → vẫn gửi.
    expect(evaluateLedgerDqgLines(T0, [row('out', 'b1', AFTER, -5, 'OUT')]).get('out')?.sent).toBe(true);
  });

  it('phiếu nhập: ròng âm → không gửi', () => {
    const out = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 5, 'IMPORT'), row('b', 'b1', AFTER, -7, 'IMPORT')]);
    expect(out.get('a')?.sent).toBe(false);
  });

  it('kiểm kho: dòng khớp vẫn gửi nếu xác nhận sau lúc kết nối; trước lúc kết nối → BEFORE_CONNECTION', () => {
    const out = evaluateLedgerDqgLines(T0, [row('m', 'b1', AFTER, 4, 'TAKE'), row('k', 'b2', null, 0, 'TAKE')], {
      confirmedAt: AFTER,
    });
    expect(out.get('m')?.sent).toBe(true);
    expect(out.get('k')?.sent).toBe(true);
    const old = evaluateLedgerDqgLines(T0, [row('k', 'b2', null, 0, 'TAKE')], { confirmedAt: BEFORE });
    expect(old.get('k')?.reason).toBe('BEFORE_CONNECTION');
    const zero = evaluateLedgerDqgLines(T0, [row('x', 'b1', AFTER, 3, 'TAKE'), row('y', 'b1', AFTER, -3, 'TAKE')]);
    expect(zero.get('x')?.sent).toBe(true);
  });

  it('kiểm kho dữ liệu cũ thiếu tồn → MISSING_COUNT_DATA (trước cả lý do hàng hoá)', () => {
    const out = evaluateLedgerDqgLines(T0, [row('k', 'b2', null, 0, 'TAKE', goodLine(), { missingCountData: true })], {
      confirmedAt: AFTER,
    });
    expect(out.get('k')).toMatchObject({ sent: false, reason: 'MISSING_COUNT_DATA' });
  });

  it('xuất dùng nội bộ: slot IN/OUT tách ròng riêng', () => {
    const out = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, -2, 'OUT'), row('b', 'b2', AFTER, 2, 'IN')]);
    expect(out.get('a')?.sent).toBe(true);
    expect(out.get('b')?.sent).toBe(true);
  });
});

describe('evaluateLedgerDqgLines — theo phiếu đã gửi (basis SENT)', () => {
  const sentItems = [{ drugId: 'VD-1', batchNo: 'LO-1', expiryDate: '2030-01-01' }];

  it('dòng có trong payload đã gửi → sent, basis SENT dù dữ liệu hiện tại đã đổi (vd thuốc nay tự thêm)', () => {
    const changed = goodLine();
    changed.drug!.source = 'MANUAL';
    const out = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IMPORT', changed)], {
      submissions: new Map([sub('COMPLETED', sentItems, 'IMPORT')]),
    });
    expect(out.get('a')).toEqual({ sent: true, reason: null, reasonText: null, basis: 'SENT', slotStatus: 'SENT' });
  });

  it('dòng không có trong payload: lý do hiện tại nếu có, không thì NOT_IN_SENT_PAYLOAD', () => {
    const subs = new Map([sub('REJECTED', sentItems, 'IMPORT')]);
    const other = { ...goodLine(), batchNumber: 'LO-2' };
    expect(
      evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IMPORT', other)], { submissions: subs }).get('a'),
    ).toMatchObject({ sent: false, reason: 'NOT_IN_SENT_PAYLOAD', basis: 'SENT' });
    const goods = { ...goodLine(), productType: 'GOODS', drug: null };
    expect(
      evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IMPORT', goods)], { submissions: subs }).get('a'),
    ).toMatchObject({ sent: false, reason: 'NOT_DRUG', basis: 'SENT' });
    const noPack = goodLine();
    noPack.drug!.packagings = [];
    expect(
      evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IMPORT', noPack)], {
        submissions: new Map([sub('SKIPPED', null, 'IMPORT')]),
      }).get('a'),
    ).toMatchObject({ sent: false, reason: 'NO_PACKAGING', basis: 'SKIPPED' });
  });

  it('khớp theo hạn dùng: cùng số lô khác hạn → không có trong payload', () => {
    const out = evaluateLedgerDqgLines(
      T0,
      [row('a', 'b1', AFTER, 10, 'IMPORT', goodLine(), { expiryDate: '2031-01-01' })],
      {
        submissions: new Map([sub('COMPLETED', sentItems, 'IMPORT')]),
      },
    );
    expect(out.get('a')?.reason).toBe('NOT_IN_SENT_PAYLOAD');
  });

  it('slot SKIPPED → mọi dòng không gửi', () => {
    const out = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IMPORT')], {
      submissions: new Map([sub('SKIPPED', null, 'IMPORT')]),
    });
    expect(out.get('a')).toMatchObject({ sent: false, reason: 'NOT_IN_SENT_PAYLOAD', basis: 'SKIPPED' });
  });

  it('lượt PENDING hoặc slot khác → tính theo dữ liệu hiện tại', () => {
    const pending = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IMPORT')], {
      submissions: new Map([sub('PENDING', sentItems, 'IMPORT')]),
    });
    expect(pending.get('a')?.basis).toBe('CURRENT');
    const otherSlot = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IMPORT')], {
      submissions: new Map([sub('COMPLETED', sentItems, 'SALE')]),
    });
    expect(otherSlot.get('a')?.basis).toBe('CURRENT');
  });

  it('đã ngắt kết nối: có phiếu đã gửi làm cơ sở thì giữ SENT, không thì null', () => {
    const out = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IMPORT'), row('b', 'b2', AFTER, 10, 'SALE')], {
      disconnected: true,
      submissions: new Map([sub('COMPLETED', sentItems, 'IMPORT')]),
    });
    expect(out.get('a')?.basis).toBe('SENT');
    expect(out.get('b')).toBeNull();
  });
});

describe('evaluateLedgerDqgLines — slotStatus theo từng lượt gửi', () => {
  const lines = () => [
    row('in', 'b1', AFTER, 10, 'IN'),
    row('out', 'b2', AFTER, 10, 'OUT'),
    row('pending', 'b3', AFTER, 10, 'SALE'),
  ];
  const items = (batchNo: string) => [{ drugId: 'VD-1', batchNo, expiryDate: '2030-01-01' }];

  it('phiếu hai slot: slot IN đã gửi, slot OUT lỗi → mỗi dòng mang trạng thái slot của mình', () => {
    const out = evaluateLedgerDqgLines(T0, lines().slice(0, 2), {
      submissions: new Map([sub('COMPLETED', items('LO-1'), 'IN'), sub('ERROR', items('LO-1'), 'OUT')]),
    });
    expect(out.get('in')).toMatchObject({ sent: true, basis: 'SENT', slotStatus: 'SENT' });
    expect(out.get('out')).toMatchObject({ sent: true, basis: 'SENT', slotStatus: 'ERROR' });
  });

  it('ACCEPTED/SENDING → SENDING; dirty hoặc PENDING → PENDING; SKIPPED → null', () => {
    const accepted = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IN')], {
      submissions: new Map([sub('ACCEPTED', items('LO-1'), 'IN')]),
    });
    expect(accepted.get('a')?.slotStatus).toBe('SENDING');
    const dirty = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IN')], {
      submissions: new Map([['IN', { slot: 'IN', status: 'COMPLETED', dirty: true, items: items('LO-1') }]]),
    });
    expect(dirty.get('a')?.slotStatus).toBe('PENDING');
    const pending = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IN')], {
      submissions: new Map([sub('PENDING', null, 'IN')]),
    });
    expect(pending.get('a')).toMatchObject({ basis: 'CURRENT', slotStatus: 'PENDING' });
    const skipped = evaluateLedgerDqgLines(T0, [row('a', 'b1', AFTER, 10, 'IN')], {
      submissions: new Map([sub('SKIPPED', null, 'IN')]),
    });
    expect(skipped.get('a')?.slotStatus).toBeNull();
  });

  it('chưa có lượt: dòng sẽ gửi → PENDING; dòng không gửi → null', () => {
    const bad: DqgLineInput = { ...goodLine(), productType: 'GOODS' };
    const out = evaluateLedgerDqgLines(T0, [row('ok', 'b1', AFTER, 10, 'IN'), row('no', 'b2', AFTER, 10, 'IN', bad)]);
    expect(out.get('ok')?.slotStatus).toBe('PENDING');
    expect(out.get('no')?.slotStatus).toBeNull();
  });

  it('đã ngắt kết nối: lượt chưa xong → DISCONNECTED, lượt đã COMPLETED vẫn SENT', () => {
    const out = evaluateLedgerDqgLines(T0, lines().slice(0, 2), {
      disconnected: true,
      submissions: new Map([sub('COMPLETED', items('LO-1'), 'IN'), sub('SENDING', items('LO-1'), 'OUT')]),
    });
    expect(out.get('in')?.slotStatus).toBe('SENT');
    expect(out.get('out')?.slotStatus).toBe('DISCONNECTED');
  });
});
