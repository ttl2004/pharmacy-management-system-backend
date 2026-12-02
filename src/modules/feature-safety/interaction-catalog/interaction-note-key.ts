import { createHash } from 'crypto';

/** Loại dòng danh mục có thể gắn ghi chú. */
export const NOTE_KINDS = ['DRUG', 'PAIR', 'DISEASE', 'FOOD', 'MAPPING'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

const SEP = '|';

/*
 * Khoá ghi chú theo khoá tự nhiên của dòng nguồn, không dùng id tự tăng (nạp lại CSV có thể đổi id).
 * Thuốc–bệnh / thuốc–thức ăn có cặp (thuốc, tên) trùng nhau nên thêm `n` = thứ tự trong nhóm trùng theo id nguồn.
 */
export const drugKey = (ddinterId: string): string => ddinterId.trim();

/** Mỗi cặp chỉ lưu một chiều trong nguồn; sắp thứ tự để (A,B) và (B,A) ra cùng một khoá. */
export const pairKey = (idA: string, idB: string): string => [idA.trim(), idB.trim()].sort().join(SEP);

export const itemKey = (drugId: string, name: string, n: number): string => [drugId.trim(), name, n].join(SEP);

/** Tách khoá DISEASE/FOOD; tên có thể chứa `|` nên lấy đầu và cuối. Sai dạng → null. */
export function parseItemKey(refKey: string): { drugId: string; name: string; n: number } | null {
  const first = refKey.indexOf(SEP);
  const last = refKey.lastIndexOf(SEP);
  if (first <= 0 || last <= first) return null;
  const rawN = refKey.slice(last + 1);
  // Chỉ nhận số nguyên dương ngắn: `1e300` hay số khổng lồ làm OFFSET tràn và trả 500 thay vì 1600.
  if (!/^[1-9]\d{0,5}$/.test(rawN)) return null;
  const n = Number(rawN);
  return { drugId: refKey.slice(0, first), name: refKey.slice(first + 1, last), n };
}

/** Ánh xạ thuốc → hoạt chất: một dòng = một thuốc (số đăng ký); các hoạt chất của thuốc gộp chung trong dòng đó. */
export const mappingKey = (registrationNumber: string): string => registrationNumber.trim();

export function parsePairKey(refKey: string): [string, string] | null {
  const parts = refKey.split(SEP);
  return parts.length === 2 && parts[0] && parts[1] ? [parts[0], parts[1]] : null;
}

/** Băm phần nội dung nguồn mà ghi chú đi kèm; đổi nội dung thì FE nhắc xem lại ghi chú. */
export function sourceHash(...parts: (string | null | undefined)[]): string {
  return createHash('sha256')
    .update(parts.map((p) => p ?? '').join('\u0001'))
    .digest('hex');
}
