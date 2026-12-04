import { diffArrays } from 'diff';
import { distance } from 'fastest-levenshtein';

export type LeafletTextMetrics = { cer: number; wer: number; similarity: number; rawChars: number; approvedChars: number };
export type LeafletDiffSegment = { op: 'equal' | 'insert' | 'delete'; text: string };

/** Chuẩn hoá trước khi so: NFC, gộp khoảng trắng. */
export function normalizeLeafletText(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Mỗi từ khác nhau thành một ký tự để dùng chung Levenshtein bit-parallel cho khoảng cách theo từ. */
function encodeWords(words: string[], codes: Map<string, number>): string {
  let encoded = '';
  for (const word of words) {
    let code = codes.get(word);
    if (code === undefined) {
      // `fastest-levenshtein` đọc theo mã UTF-16: tối đa 65536 từ khác nhau, tờ HDSD không chạm tới.
      code = codes.size % 0x10000;
      codes.set(word, code);
    }
    encoded += String.fromCharCode(code);
  }
  return encoded;
}

/** So bản raw với bản duyệt: CER, WER tính trên độ dài bản duyệt; độ giống = max(0, 1 - CER). */
export function computeTextMetrics(raw: string, approved: string): LeafletTextMetrics {
  const from = normalizeLeafletText(raw);
  const to = normalizeLeafletText(approved);
  const words = (text: string) => (text ? text.split(' ') : []);
  const codes = new Map<string, number>();
  const toWords = words(to);
  const cer = distance(from, to) / Math.max(to.length, 1);
  const wer = distance(encodeWords(words(from), codes), encodeWords(toWords, codes)) / Math.max(toWords.length, 1);
  return { cer, wer, similarity: Math.max(0, 1 - cer), rawChars: from.length, approvedChars: to.length };
}

const isBlank = (token: string) => /^\s+$/.test(token);

/** Các đoạn giống / thêm / xoá theo từ để tô màu; khác nhau về khoảng trắng không tính. */
export function diffSegments(raw: string, approved: string): LeafletDiffSegment[] {
  const tokens = (text: string) => text.normalize('NFC').split(/(\s+)/).filter(Boolean);
  const changes = diffArrays(tokens(raw), tokens(approved), {
    comparator: (left: string, right: string) => left === right || (isBlank(left) && isBlank(right)),
  });
  return changes.map((change) => ({
    op: change.added ? 'insert' : change.removed ? 'delete' : 'equal',
    text: change.value.join(''),
  }));
}
