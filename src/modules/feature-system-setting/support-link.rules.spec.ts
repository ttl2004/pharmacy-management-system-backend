import type { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { normalizeSupportLinks, normalizeSupportUrl } from './support-link.rules';

const fails = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as ErrorException).errorCode;
  }
  return null;
};

describe('support-link.rules', () => {
  it('cắt khoảng trắng, giữ nguyên phần còn lại (cùng chuỗi → cùng QR)', () => {
    expect(normalizeSupportUrl('  https://zalo.me/0123  ')).toBe('https://zalo.me/0123');
    expect(normalizeSupportUrl('https://zalo.me/0123/')).toBe('https://zalo.me/0123/');
  });

  it.each(['', '   ', 'zalo.me/123', 'javascript:alert(1)', 'data:text/html,x', 'ftp://a.b/c', 'https://'])(
    'từ chối link %j',
    (raw) => expect(fails(() => normalizeSupportUrl(raw))).toBe(ErrorCode.HTTP_BAD_REQUEST),
  );

  it('từ chối link quá dài', () => {
    expect(fails(() => normalizeSupportUrl(`https://a.vn/${'x'.repeat(2048)}`))).toBe(ErrorCode.HTTP_BAD_REQUEST);
  });

  it('danh sách: cắt nhãn, giữ thứ tự', () => {
    expect(
      normalizeSupportLinks([
        { label: ' Zalo ', url: 'https://zalo.me/1' },
        { label: 'Facebook', url: 'https://fb.com/a' },
      ]),
    ).toEqual([
      { label: 'Zalo', url: 'https://zalo.me/1' },
      { label: 'Facebook', url: 'https://fb.com/a' },
    ]);
  });

  it('từ chối: quá 6 kênh, nhãn rỗng/quá dài, link trùng', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ label: `k${i}`, url: `https://a.vn/${i}` }));
    expect(fails(() => normalizeSupportLinks(many))).toBe(ErrorCode.HTTP_BAD_REQUEST);
    expect(fails(() => normalizeSupportLinks([{ label: ' ', url: 'https://a.vn' }]))).toBe(ErrorCode.HTTP_BAD_REQUEST);
    expect(fails(() => normalizeSupportLinks([{ label: 'x'.repeat(51), url: 'https://a.vn' }]))).toBe(
      ErrorCode.HTTP_BAD_REQUEST,
    );
    expect(
      fails(() =>
        normalizeSupportLinks([
          { label: 'a', url: 'https://a.vn' },
          { label: 'b', url: ' https://a.vn ' },
        ]),
      ),
    ).toBe(ErrorCode.HTTP_BAD_REQUEST);
  });

  it('đúng 6 kênh vẫn hợp lệ', () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ label: `k${i}`, url: `https://a.vn/${i}` }));
    expect(normalizeSupportLinks(six)).toHaveLength(6);
  });
});
