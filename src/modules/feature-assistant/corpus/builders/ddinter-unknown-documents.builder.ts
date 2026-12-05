import { toCorpusDocument } from '../corpus-content-hash';
import type { CorpusDocument } from '../corpus-document.types';
import { SECTION_UNKNOWN } from '../corpus-section-catalog';
import { buildUnknownText, type VietnameseNameMap } from '../ddinter-document-text';
import type { CorpusTx } from './drug-corpus-rows.query';

interface UnknownRow {
  id: string;
  name: string;
  others: string[];
}

/** Các cặp mức Unknown gộp thành một tài liệu cho mỗi hoạt chất; mỗi cặp nằm trong danh sách của cả hai bên. */
export async function* buildUnknownDocuments(
  tx: CorpusTx,
  names: VietnameseNameMap,
  batchSize: number,
): AsyncGenerator<CorpusDocument> {
  let afterId = '';
  for (;;) {
    const rows = await tx.$queryRaw<UnknownRow[]>`
      WITH pairs AS (
        SELECT "DDInterID_A" AS id, "Drug_A" AS self, "Drug_B" AS other
        FROM ddinter_interactions_final WHERE "Level" = 'Unknown'
        UNION ALL
        SELECT "DDInterID_B", "Drug_B", "Drug_A"
        FROM ddinter_interactions_final WHERE "Level" = 'Unknown'
      )
      SELECT p.id, COALESCE(max(dd."Drug"), max(p.self)) AS name,
        array_agg(DISTINCT p.other ORDER BY p.other) AS others
      FROM pairs p
      LEFT JOIN ddinter_drugs dd ON dd."DDInterID" = p.id
      WHERE p.id > ${afterId}
      GROUP BY p.id
      ORDER BY p.id
      LIMIT ${batchSize}
    `;
    if (!rows.length) return;
    afterId = rows[rows.length - 1].id;
    for (const row of rows) {
      yield toCorpusDocument({
        docId: `ddinter-unknown:${row.id}`,
        docType: 'ddinter_unknown',
        section: SECTION_UNKNOWN,
        title: row.name,
        text: buildUnknownText(row.id, row.name, row.others, names),
        metadata: { ddinter_ids: [row.id], level: 'Unknown', source: 'DDInter' },
      });
    }
  }
}
