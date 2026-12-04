import { baseUnitNationalCode, dqgMappingProblem } from './dqg-mapping.rule';

describe('dqgMappingProblem', () => {
  const pack = ['U14'];
  it('không có drug hoặc drug MANUAL → NOT_DQG', () => {
    expect(dqgMappingProblem({ source: null, baseUnitCode: 'U14', packagingCodes: pack })).toBe('NOT_DQG');
    expect(dqgMappingProblem({ source: 'MANUAL', baseUnitCode: 'U14', packagingCodes: pack })).toBe('NOT_DQG');
  });
  it('đơn vị cơ bản chưa có mã → MISSING_UNIT_CODE', () => {
    expect(dqgMappingProblem({ source: 'DQG', baseUnitCode: null, packagingCodes: pack })).toBe('MISSING_UNIT_CODE');
  });
  it('thuốc không có quy cách → NO_PACKAGING, ưu tiên hơn thiếu mã / mã không khớp', () => {
    expect(dqgMappingProblem({ source: 'DQG', baseUnitCode: 'U14', packagingCodes: [] })).toBe('NO_PACKAGING');
    expect(dqgMappingProblem({ source: 'DQG', baseUnitCode: null, packagingCodes: [] })).toBe('NO_PACKAGING');
    expect(dqgMappingProblem({ source: 'MANUAL', baseUnitCode: 'U14', packagingCodes: [] })).toBe('NOT_DQG');
  });
  it('mã không thuộc quy cách → UNIT_NOT_IN_PACKAGING', () => {
    expect(dqgMappingProblem({ source: 'DQG', baseUnitCode: 'U10', packagingCodes: pack })).toBe(
      'UNIT_NOT_IN_PACKAGING',
    );
  });
  it('đủ điều kiện → null', () => {
    expect(dqgMappingProblem({ source: 'DQG', baseUnitCode: 'U14', packagingCodes: pack })).toBeNull();
  });
});

describe('baseUnitNationalCode', () => {
  it('ưu tiên mã ở product_units, thiếu thì lấy ở units (fallback)', () => {
    expect(baseUnitNationalCode([{ isBaseUnit: true, nationalUnitCode: 'A', unit: { nationalUnitCode: 'B' } }])).toBe(
      'A',
    );
    expect(baseUnitNationalCode([{ isBaseUnit: true, nationalUnitCode: null, unit: { nationalUnitCode: 'B' } }])).toBe(
      'B',
    );
  });
  it('không có mã nào hoặc không có đơn vị cơ bản → null', () => {
    expect(
      baseUnitNationalCode([{ isBaseUnit: true, nationalUnitCode: null, unit: { nationalUnitCode: null } }]),
    ).toBeNull();
    expect(
      baseUnitNationalCode([{ isBaseUnit: false, nationalUnitCode: 'A', unit: { nationalUnitCode: 'A' } }]),
    ).toBeNull();
  });
});
