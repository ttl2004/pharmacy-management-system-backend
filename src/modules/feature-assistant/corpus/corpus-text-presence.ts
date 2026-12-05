/**
 * Quy tắc "mục có nội dung" dùng chung cho builder (JS) và câu đếm độc lập (SQL). Hai bên phải cùng một tập ký tự trắng,
 * nếu không số đếm lệch và export bị từ chối.
 */
const NOT_BLANK = /[^ \t\n\r\f\v ﻿]/;

/** Cùng tập ký tự, viết cho toán tử `~` của Postgres. */
export const SQL_NOT_BLANK_PATTERN = '[^ \\t\\n\\r\\f\\v\\u00a0\\ufeff]';

export function hasContent(value: string | null | undefined): value is string {
  return typeof value === 'string' && NOT_BLANK.test(value);
}
