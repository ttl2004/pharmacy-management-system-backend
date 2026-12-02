import { drugKey, itemKey, mappingKey, pairKey, parseItemKey, parsePairKey, sourceHash } from './interaction-note-key';

describe('interaction-note-key', () => {
  it('pairKey không phụ thuộc chiều cặp', () => {
    expect(pairKey('DDInter1', 'DDInter12')).toBe(pairKey('DDInter12', 'DDInter1'));
    expect(parsePairKey(pairKey('DDInter2', 'DDInter1'))).toEqual(['DDInter1', 'DDInter2']);
  });

  it('parsePairKey từ chối khoá sai dạng', () => {
    expect(parsePairKey('DDInter1')).toBeNull();
    expect(parsePairKey('a|b|c')).toBeNull();
    expect(parsePairKey('|b')).toBeNull();
  });

  it('itemKey ↔ parseItemKey, tên chứa dấu | vẫn tách đúng', () => {
    expect(parseItemKey(itemKey('DDInter9', 'Bệnh gan', 2))).toEqual({ drugId: 'DDInter9', name: 'Bệnh gan', n: 2 });
    expect(parseItemKey(itemKey('DDInter9', 'a|b', 1))).toEqual({ drugId: 'DDInter9', name: 'a|b', n: 1 });
  });

  it('parseItemKey từ chối thứ tự không hợp lệ hoặc thiếu phần', () => {
    expect(parseItemKey('DDInter9|Bệnh gan|0')).toBeNull();
    expect(parseItemKey('DDInter9|Bệnh gan|x')).toBeNull();
    expect(parseItemKey('DDInter9|Bệnh gan|1e300')).toBeNull();
    expect(parseItemKey('DDInter9|Bệnh gan|9999999')).toBeNull();
    expect(parseItemKey('DDInter9|1')).toBeNull();
    expect(parseItemKey('|Bệnh|1')).toBeNull();
  });

  it('drugKey cắt khoảng trắng; sourceHash ổn định, phân biệt ranh giới giữa các phần', () => {
    expect(drugKey(' DDInter1 ')).toBe('DDInter1');
    expect(sourceHash('a', 'b')).toBe(sourceHash('a', 'b'));
    expect(sourceHash('a', 'b')).not.toBe(sourceHash('ab', null));
    expect(sourceHash(null, 'x')).not.toBe(sourceHash('x', null));
  });

  it('mappingKey: một dòng = một thuốc, khoá là số đăng ký đã cắt khoảng trắng', () => {
    expect(mappingKey(' VD-12777-10 ')).toBe('VD-12777-10');
    expect(mappingKey('VD-1-10')).toBe('VD-1-10');
  });
});
