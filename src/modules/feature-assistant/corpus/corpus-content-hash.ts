import { createHash } from 'node:crypto';
import type { CorpusDocument } from './corpus-document.types';

/** JSON ổn định: khoá object sắp xếp đệ quy, mảng giữ thứ tự, bỏ giá trị `undefined`. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function computeContentHash(doc: Omit<CorpusDocument, 'contentHash'>): string {
  return createHash('sha256').update(stableStringify(doc), 'utf8').digest('hex');
}

export function toCorpusDocument(doc: Omit<CorpusDocument, 'contentHash'>): CorpusDocument {
  return { ...doc, contentHash: computeContentHash(doc) };
}
