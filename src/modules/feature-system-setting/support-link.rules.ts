import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';

export const MAX_SUPPORT_LINKS = 6;
export const MAX_LABEL_LENGTH = 50;
export const MAX_URL_LENGTH = 2048;

export interface SupportLinkInput {
  label: string;
  url: string;
}

function bad(message: string): ErrorException {
  return new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message });
}

/** Chỉ nhận http/https có host; chặn javascript:, data:, … Trả chuỗi đã cắt khoảng trắng, KHÔNG chuẩn hoá thêm
 *  (cùng chuỗi luôn ra cùng mã QR). */
export function normalizeSupportUrl(raw: string): string {
  const url = raw.trim();
  if (url.length === 0) throw bad('Link không được để trống');
  if (url.length > MAX_URL_LENGTH) throw bad(`Link tối đa ${MAX_URL_LENGTH} ký tự`);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw bad(`Link không hợp lệ: ${url}`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    throw bad('Link phải bắt đầu bằng http:// hoặc https://');
  }
  return url;
}

/** Kiểm tra cả danh sách: tối đa 6, nhãn 1–50 ký tự, link hợp lệ và không trùng. */
export function normalizeSupportLinks(items: SupportLinkInput[]): SupportLinkInput[] {
  if (items.length > MAX_SUPPORT_LINKS) throw bad(`Tối đa ${MAX_SUPPORT_LINKS} kênh hỗ trợ`);
  const seen = new Set<string>();
  return items.map((item) => {
    const label = item.label.trim();
    if (label.length === 0) throw bad('Nhãn không được để trống');
    if (label.length > MAX_LABEL_LENGTH) throw bad(`Nhãn tối đa ${MAX_LABEL_LENGTH} ký tự`);
    const url = normalizeSupportUrl(item.url);
    if (seen.has(url)) throw bad(`Link bị trùng: ${url}`);
    seen.add(url);
    return { label, url };
  });
}
