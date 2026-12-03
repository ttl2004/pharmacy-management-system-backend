import { baseUnitCodeProblem } from './dqg-base-unit.rule';

describe('baseUnitCodeProblem', () => {
  it('thuốc có quy cách: thiếu mã → MISSING, mã không thuộc quy cách → NOT_IN_PACKAGING, khớp → null', () => {
    expect(baseUnitCodeProblem(null, ['U1'])).toBe('MISSING');
    expect(baseUnitCodeProblem('U2', ['U1'])).toBe('NOT_IN_PACKAGING');
    expect(baseUnitCodeProblem('U1', ['U1'])).toBeNull();
  });

  it('thuốc không có quy cách → không chặn, kể cả đơn vị chưa có mã', () => {
    expect(baseUnitCodeProblem('U1', [])).toBeNull();
    expect(baseUnitCodeProblem(null, [])).toBeNull();
    expect(baseUnitCodeProblem(undefined, [])).toBeNull();
  });
});
