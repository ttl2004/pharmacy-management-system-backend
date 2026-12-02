import { sourceHash } from './interaction-note-key';

/** Ghi chú trả cho FE kèm theo một dòng danh mục. */
export interface NoteView {
  content: string;
  version: number;
  updatedById: string;
  updatedByName: string;
  updatedAt: Date;
  /** true = nội dung nguồn đã đổi kể từ lúc lưu ghi chú → nên xem lại. */
  stale: boolean;
}

/** Băm nội dung nguồn của một cặp hoạt chất (dùng chung cho tab cặp hoạt chất và tra thuốc - thuốc). */
export const pairHash = (r: { level: string; interaction: string | null; management: string | null }): string =>
  sourceHash(r.level, r.interaction, r.management);

export function toNoteView(
  n: {
    content: string;
    version: number;
    updatedById: string;
    updatedByName: string;
    updatedAt: Date;
    sourceHash: string;
  },
  currentHash: string,
): NoteView {
  return {
    content: n.content,
    version: n.version,
    updatedById: n.updatedById,
    updatedByName: n.updatedByName,
    updatedAt: n.updatedAt,
    stale: n.sourceHash !== currentHash,
  };
}
