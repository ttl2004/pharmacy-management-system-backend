import { toCorpusDocument } from '../corpus-content-hash';
import type { CorpusDocument, CorpusMetadata } from '../corpus-document.types';
import { CLINICAL_SECTIONS, SECTION_OVERVIEW, type ClinicalSectionDef } from '../corpus-section-catalog';
import { hasContent } from '../corpus-text-presence';
import { buildDrugOverviewText, buildDrugSectionText, formatIngredients } from '../drug-document-text';
import { readDrugCorpusRows, type CorpusTx, type DrugCorpusRow } from './drug-corpus-rows.query';

/** DQG trước, tờ HDSD đã gắn bổ sung mục DQG không có. */
export function resolveSectionBody(
  row: DrugCorpusRow,
  def: ClinicalSectionDef,
): { body: string; source: 'DQG' | 'HDSD' } | null {
  const fromDrug = row.clinical[def.drugColumn];
  if (hasContent(fromDrug)) return { body: fromDrug.trim(), source: 'DQG' };
  const fromLeaflet = def.leafletKey ? row.leaflet?.finalFields[def.leafletKey] : null;
  if (hasContent(fromLeaflet)) return { body: fromLeaflet.trim(), source: 'HDSD' };
  return null;
}

const sortedUnique = (values: string[]): string[] => [...new Set(values)].sort();

export function drugMetadata(row: DrugCorpusRow): CorpusMetadata {
  const matched = row.mappings.filter((m) => m.ddinterId);
  return {
    drug_id: row.id,
    drug_name: row.name,
    registration_number: row.registrationNumber,
    is_prescription: row.isPrescription,
    special_control_type: row.specialControlType,
    manufacturer_name: row.manufacturerName,
    ingredients: formatIngredients(row, false),
    ddinter_ids: sortedUnique(matched.map((m) => m.ddinterId!)),
    ddinter_unverified_ids: sortedUnique(matched.filter((m) => m.needsReview).map((m) => m.ddinterId!)),
  };
}

export async function* buildDrugOverviewDocuments(tx: CorpusTx, batchSize: number): AsyncGenerator<CorpusDocument> {
  for await (const rows of readDrugCorpusRows(tx, batchSize)) {
    for (const row of rows) {
      const missing = CLINICAL_SECTIONS.filter((def) => !resolveSectionBody(row, def)).map((def) => def.label);
      yield toCorpusDocument({
        docId: `drug:${row.id}:${SECTION_OVERVIEW}`,
        docType: 'drug_overview',
        section: SECTION_OVERVIEW,
        title: row.name,
        text: buildDrugOverviewText(row, missing),
        metadata: { ...drugMetadata(row), product_ids: row.productIds, source: 'DQG' },
      });
    }
  }
}

export async function* buildDrugSectionDocuments(tx: CorpusTx, batchSize: number): AsyncGenerator<CorpusDocument> {
  for await (const rows of readDrugCorpusRows(tx, batchSize)) {
    for (const row of rows) {
      for (const def of CLINICAL_SECTIONS) {
        const resolved = resolveSectionBody(row, def);
        if (!resolved) continue;
        yield toCorpusDocument({
          docId: `drug:${row.id}:${def.section}`,
          docType: 'drug_section',
          section: def.section,
          title: row.name,
          text: buildDrugSectionText(row, def, resolved.body),
          metadata: {
            ...drugMetadata(row),
            source: resolved.source,
            ...(resolved.source === 'HDSD' ? { leaflet_version: row.leaflet!.version } : {}),
          },
        });
      }
    }
  }
}
