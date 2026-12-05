import { toCorpusDocument } from '../corpus-content-hash';
import type { CorpusDocument } from '../corpus-document.types';
import { SECTION_PAIR } from '../corpus-section-catalog';
import { buildPairText, type PairRow, type VietnameseNameMap } from '../ddinter-document-text';
import type { CorpusTx } from './drug-corpus-rows.query';

/** Cặp tương tác có mức độ. Production không lưu trùng hai chiều (đo ngày 05/12/2026). */
export async function* buildPairDocuments(
  tx: CorpusTx,
  names: VietnameseNameMap,
  batchSize: number,
): AsyncGenerator<CorpusDocument> {
  let afterId = -1;
  for (;;) {
    const rows = await tx.$queryRaw<PairRow[]>`
      SELECT "InteractionID" AS id, "DDInterID_A" AS "ddinterIdA", "Drug_A" AS "drugA",
        "DDInterID_B" AS "ddinterIdB", "Drug_B" AS "drugB", "Level" AS level,
        "Interaction" AS interaction, "Management" AS management
      FROM ddinter_interactions_final
      WHERE "Level" IN ('Major', 'Moderate', 'Minor') AND "InteractionID" > ${afterId}
      ORDER BY "InteractionID"
      LIMIT ${batchSize}
    `;
    if (!rows.length) return;
    afterId = rows[rows.length - 1].id;
    for (const row of rows) {
      yield toCorpusDocument({
        docId: `ddinter-pair:${row.id}`,
        docType: 'ddinter_pair',
        section: SECTION_PAIR,
        title: `${row.drugA} + ${row.drugB}`,
        text: buildPairText(row, names),
        metadata: { ddinter_ids: [row.ddinterIdA, row.ddinterIdB].sort(), level: row.level, source: 'DDInter' },
      });
    }
  }
}
