import { toCorpusDocument } from '../corpus-content-hash';
import type { CorpusDocument } from '../corpus-document.types';
import { SECTION_DISEASE, SECTION_FOOD } from '../corpus-section-catalog';
import {
  buildDiseaseText,
  buildFoodText,
  type DiseaseRow,
  type FoodRow,
  type VietnameseNameMap,
} from '../ddinter-document-text';
import type { CorpusTx } from './drug-corpus-rows.query';

const metadata = (drugId: string, severity: string) => ({ ddinter_ids: [drugId], level: severity, source: 'DDInter' });

export async function* buildDiseaseDocuments(
  tx: CorpusTx,
  names: VietnameseNameMap,
  batchSize: number,
): AsyncGenerator<CorpusDocument> {
  let afterId = -1;
  for (;;) {
    const rows = await tx.$queryRaw<DiseaseRow[]>`
      SELECT id, drug_id AS "drugId", drug_name AS "drugName", severity, disease_name AS "diseaseName", description
      FROM drug_disease_interactions
      WHERE id > ${afterId}
      ORDER BY id
      LIMIT ${batchSize}
    `;
    if (!rows.length) return;
    afterId = rows[rows.length - 1].id;
    for (const row of rows) {
      yield toCorpusDocument({
        docId: `ddinter-disease:${row.id}`,
        docType: 'ddinter_disease',
        section: SECTION_DISEASE,
        title: `${row.drugName} - ${row.diseaseName}`,
        text: buildDiseaseText(row, names),
        metadata: metadata(row.drugId, row.severity),
      });
    }
  }
}

export async function* buildFoodDocuments(
  tx: CorpusTx,
  names: VietnameseNameMap,
  batchSize: number,
): AsyncGenerator<CorpusDocument> {
  let afterId = -1;
  for (;;) {
    const rows = await tx.$queryRaw<FoodRow[]>`
      SELECT id, drug_id AS "drugId", drug_name AS "drugName", severity, food_name AS "foodName",
        description, management, mechanism
      FROM drug_food_interactions
      WHERE id > ${afterId}
      ORDER BY id
      LIMIT ${batchSize}
    `;
    if (!rows.length) return;
    afterId = rows[rows.length - 1].id;
    for (const row of rows) {
      yield toCorpusDocument({
        docId: `ddinter-food:${row.id}`,
        docType: 'ddinter_food',
        section: SECTION_FOOD,
        title: `${row.drugName} - ${row.foodName}`,
        text: buildFoodText(row, names),
        metadata: metadata(row.drugId, row.severity),
      });
    }
  }
}
