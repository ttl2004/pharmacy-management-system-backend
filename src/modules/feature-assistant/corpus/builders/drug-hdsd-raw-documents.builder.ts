import { toCorpusDocument } from '../corpus-content-hash';
import type { CorpusDocument } from '../corpus-document.types';
import { SECTION_HDSD_GOC } from '../corpus-section-catalog';
import { buildDrugHdsdRawText } from '../drug-document-text';
import { pickHdsdText } from '../hdsd-raw-text';
import { readDrugCorpusRows, type CorpusTx } from './drug-corpus-rows.query';
import { drugMetadata } from './drug-documents.builder';

/**
 * PHA-86: mỗi thuốc có tờ HDSD đã gắn thêm một doc `hdsd_goc` chứa text HDSD (approvedText, rỗng thì rawText),
 * bổ sung phần thông tin mà các field tách từ HDSD không bao quát. Không cần tờ đã có `finalFields`: chỉ cần có text
 * thật. Thuốc không có text thì không sinh doc.
 */
export async function* buildDrugHdsdRawDocuments(tx: CorpusTx, batchSize: number): AsyncGenerator<CorpusDocument> {
  for await (const rows of readDrugCorpusRows(tx, batchSize)) {
    for (const row of rows) {
      if (!row.hdsd) continue;
      const body = pickHdsdText(row.hdsd.approvedText, row.hdsd.rawText);
      if (!body) continue;
      yield toCorpusDocument({
        docId: `drug:${row.id}:${SECTION_HDSD_GOC}`,
        docType: 'drug_section',
        section: SECTION_HDSD_GOC,
        title: row.name,
        text: buildDrugHdsdRawText(row, body),
        metadata: { ...drugMetadata(row), source: 'HDSD', leaflet_version: row.hdsd.version },
      });
    }
  }
}
