import type { CorpusDocCounts } from './corpus-document.types';

export type CorpusExportReason = 'drug-sync' | 'leaflet-attach' | 'nightly' | 'manual';

/** `corpus/latest-export.json`. */
export interface LatestExport {
  version: string;
  sha256: string;
}

/** `corpus/<version>/export.json`; RAG đối chiếu file tài liệu với nội dung này. */
export interface ExportManifest {
  format: 1;
  version: string;
  reasons: CorpusExportReason[];
  full: boolean;
  createdAt: string;
  durationMs: number;
  expectedCounts: CorpusDocCounts;
  writtenCounts: CorpusDocCounts;
  documentCount: number;
  sha256: string;
}

export interface CorpusExportResult {
  status: 'exported' | 'unchanged' | 'failed';
  version: string | null;
  full: boolean;
  reasons: CorpusExportReason[];
  documentCount: number | null;
  error: string | null;
  finishedAt: string;
}
