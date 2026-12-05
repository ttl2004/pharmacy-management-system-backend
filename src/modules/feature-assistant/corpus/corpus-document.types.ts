/** Thứ tự cũng là thứ tự ghi file export. */
export const CORPUS_DOC_TYPES = [
  'drug_overview',
  'drug_section',
  'ddinter_pair',
  'ddinter_unknown',
  'ddinter_disease',
  'ddinter_food',
] as const;

export type CorpusDocType = (typeof CORPUS_DOC_TYPES)[number];

export type CorpusMetadataValue = string | number | boolean | null | string[];
export type CorpusMetadata = Record<string, CorpusMetadataValue>;

/** Một dòng JSONL trong `documents.jsonl.gz`; RAG đọc đúng các khoá này. */
export interface CorpusDocument {
  docId: string;
  docType: CorpusDocType;
  section: string;
  title: string;
  text: string;
  metadata: CorpusMetadata;
  contentHash: string;
}

export type CorpusDocCounts = Record<CorpusDocType, number>;

export const emptyCounts = (): CorpusDocCounts =>
  Object.fromEntries(CORPUS_DOC_TYPES.map((type) => [type, 0])) as CorpusDocCounts;
