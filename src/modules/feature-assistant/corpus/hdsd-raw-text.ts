/**
 * Chọn và làm sạch text HDSD gốc cho mục `hdsd_goc` (PHA-86).
 * Nguồn ưu tiên: approvedText (bản đã duyệt), rỗng thì rawText (OCR/PDF/import CSV).
 */

/**
 * Có ít nhất một ký tự không phải khoảng trắng và không phải ký tự rác `|`, `'`.
 * Liệt kê tường minh (không dùng `\s`) để khớp từng ký tự với SQL_HDSD_NOT_BLANK_PATTERN bên dưới.
 */
const HDSD_NOT_BLANK = /[^ \t\n\r\f\v ﻿|']/;

/** Cùng tập ký tự, viết cho toán tử `~` của Postgres (`'` = dấu nháy đơn, tránh phá chuỗi SQL). */
export const SQL_HDSD_NOT_BLANK_PATTERN = '[^ \\t\\n\\r\\f\\v\\u00a0\\ufeff|\\u0027]';

export function hasHdsdContent(value: string | null | undefined): value is string {
  return typeof value === 'string' && HDSD_NOT_BLANK.test(value);
}

/**
 * Chỉ bỏ ký tự rác Ở ĐẦU DÒNG (OCR hay sinh `|`, `'`), khoảng trắng cuối dòng, gộp khoảng trắng thừa và dòng trống thừa.
 * Không đụng `|`, `'` nằm giữa dòng.
 */
export function cleanHdsdText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^[ \t\f\v ﻿|']+/, '').replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** approvedText nếu có nội dung, không thì rawText; null khi cả hai trống. */
export function pickHdsdText(approvedText: string | null, rawText: string | null): string | null {
  const source = hasHdsdContent(approvedText) ? approvedText : hasHdsdContent(rawText) ? rawText : null;
  return source ? cleanHdsdText(source) : null;
}
