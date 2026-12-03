import { checkDqgLine, type DqgLineInput } from './dqg-line.rule';

const okLine = (): DqgLineInput => ({
  productType: 'DRUG',
  trackBatches: true,
  batchNumber: 'LO-1',
  drug: { code: 'VD-1', source: 'DQG', packagings: [{ nationalUnitCode: 'VIEN' }] },
  units: [{ isBaseUnit: true, nationalUnitCode: 'VIEN', unit: { nationalUnitCode: null } }],
});

describe('checkDqgLine — luật bỏ dòng khi gửi CSDL Dược', () => {
  it('dòng hợp lệ → không có lý do, trả mã đơn vị', () => {
    expect(checkDqgLine(okLine())).toEqual({ reason: null, unitId: 'VIEN' });
  });

  it('mã đơn vị lấy ở units khi product_units không có', () => {
    const line = okLine();
    line.units = [{ isBaseUnit: true, nationalUnitCode: null, unit: { nationalUnitCode: 'VIEN' } }];
    expect(checkDqgLine(line)).toEqual({ reason: null, unitId: 'VIEN' });
  });

  it.each([
    ['NOT_DRUG (hàng hoá)', (l: DqgLineInput) => (l.productType = 'GOODS'), 'NOT_DRUG'],
    ['NOT_DRUG (không gắn thuốc)', (l: DqgLineInput) => (l.drug = null), 'NOT_DRUG'],
    ['NOT_DQG', (l: DqgLineInput) => (l.drug!.source = 'MANUAL'), 'NOT_DQG'],
    ['NO_LOT (không quản lý lô)', (l: DqgLineInput) => (l.trackBatches = false), 'NO_LOT'],
    ['NO_LOT (lô KHONG-LO)', (l: DqgLineInput) => (l.batchNumber = 'KHONG-LO'), 'NO_LOT'],
    ['CODE_TOO_LONG', (l: DqgLineInput) => (l.drug!.code = 'X'.repeat(21)), 'CODE_TOO_LONG'],
    ['MISSING_UNIT_CODE', (l: DqgLineInput) => (l.units = []), 'MISSING_UNIT_CODE'],
    ['NO_PACKAGING', (l: DqgLineInput) => (l.drug!.packagings = []), 'NO_PACKAGING'],
    [
      'NO_PACKAGING (ưu tiên hơn thiếu mã đơn vị)',
      (l: DqgLineInput) => {
        l.drug!.packagings = [];
        l.units = [];
      },
      'NO_PACKAGING',
    ],
    [
      'UNIT_NOT_IN_PACKAGING',
      (l: DqgLineInput) => (l.drug!.packagings = [{ nationalUnitCode: 'VI' }]),
      'UNIT_NOT_IN_PACKAGING',
    ],
  ])('%s', (_name, mutate, reason) => {
    const line = okLine();
    mutate(line);
    expect(checkDqgLine(line).reason).toBe(reason);
  });

  it('thứ tự ưu tiên: hàng hoá trước lô, mã dài 20 ký tự vẫn hợp lệ', () => {
    const line = okLine();
    line.productType = 'GOODS';
    line.trackBatches = false;
    expect(checkDqgLine(line).reason).toBe('NOT_DRUG');
    const edge = okLine();
    edge.drug!.code = 'X'.repeat(20);
    expect(checkDqgLine(edge).reason).toBeNull();
  });
});
