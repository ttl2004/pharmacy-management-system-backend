/** Shape của `GET /admin/reindex/status` bên RAG service. */
export interface RagReindexRun {
  version: string;
  status: 'succeeded' | 'failed';
  mode: 'full' | 'incremental';
  base: boolean;
  startedAt: string;
  finishedAt: string | null;
  added: number;
  updated: number;
  deleted: number;
  warnings: string[];
  error: string | null;
}

export interface RagReindexStatus {
  state: 'idle' | 'running';
  running: { version: string; full: boolean; phase: string; processed: number; total: number } | null;
  pending: { version: string; full: boolean } | null;
  currentVersion: string | null;
  stats: { drugs: number; chunks: number } | null;
  recentRuns: RagReindexRun[];
}
