import { decodeLedgerCursor, encodeLedgerCursor, groupKeyOf } from './ledger-cursor';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

describe('con trỏ sổ kho gom theo phiếu', () => {
  const key = groupKeyOf({ branchId: UUID_A, refType: 'ORDER', refId: UUID_B, type: 'RETURN_IN' });

  it('khoá nhóm gồm đủ chi nhánh, loại chứng từ, mã chứng từ, loại hiển thị', () => {
    expect(key).toBe(`${UUID_A}|ORDER|${UUID_B}|RETURN_IN`);
  });

  it('mã hoá rồi giải mã ra đúng (thời gian, khoá)', () => {
    const at = new Date('2026-12-03T03:15:22.123Z');
    const raw = encodeLedgerCursor({ at, key });
    expect(decodeLedgerCursor(raw)).toEqual({ at, key });
  });

  it('uuid chữ hoa trong cursor được chuẩn hoá về chữ thường', () => {
    const upper = `${UUID_A.toUpperCase()}|ORDER|${UUID_B.toUpperCase()}|SALE`;
    const raw = Buffer.from(JSON.stringify({ a: '2026-01-01T00:00:00.000Z', k: upper })).toString('base64url');
    expect(decodeLedgerCursor(raw).key).toBe(`${UUID_A}|ORDER|${UUID_B}|SALE`);
  });

  it.each([
    ['không phải base64 JSON', 'abc'],
    ['thiếu trường', Buffer.from('{"a":"2026-01-01T00:00:00.000Z"}').toString('base64url')],
    [
      'thời gian sai',
      Buffer.from(JSON.stringify({ a: 'x', k: `${UUID_A}|ORDER|${UUID_B}|SALE` })).toString('base64url'),
    ],
    [
      'khoá sai khuôn (chống tiêm vào cột uuid)',
      Buffer.from(JSON.stringify({ a: '2026-01-01T00:00:00.000Z', k: "x'; DROP" })).toString('base64url'),
    ],
  ])('từ chối cursor %s bằng 400', (_name, raw) => {
    expect(() => decodeLedgerCursor(raw)).toThrow('cursor không hợp lệ');
  });
});
