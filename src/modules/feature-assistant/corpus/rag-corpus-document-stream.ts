import {
  buildDiseaseDocuments,
  buildFoodDocuments,
} from './builders/ddinter-disease-food-documents.builder';
import { buildPairDocuments } from './builders/ddinter-pair-documents.builder';
import { buildUnknownDocuments } from './builders/ddinter-unknown-documents.builder';
import { loadVietnameseNames } from './builders/ddinter-vietnamese-names.query';
import type { CorpusTx } from './builders/drug-corpus-rows.query';
import { buildDrugOverviewDocuments, buildDrugSectionDocuments } from './builders/drug-documents.builder';
import { buildDrugHdsdRawDocuments } from './builders/drug-hdsd-raw-documents.builder';
import type { CorpusDocument } from './corpus-document.types';

export const CORPUS_READ_BATCH = 1000;

/** Toàn bộ tài liệu theo đúng thứ tự `CORPUS_DOC_TYPES`; thứ tự cố định để sha256 ổn định. */
export async function* streamCorpusDocuments(tx: CorpusTx): AsyncGenerator<CorpusDocument> {
  const names = await loadVietnameseNames(tx);
  yield* buildDrugOverviewDocuments(tx, CORPUS_READ_BATCH);
  yield* buildDrugSectionDocuments(tx, CORPUS_READ_BATCH);
  yield* buildDrugHdsdRawDocuments(tx, CORPUS_READ_BATCH);
  yield* buildPairDocuments(tx, names, CORPUS_READ_BATCH);
  yield* buildUnknownDocuments(tx, names, CORPUS_READ_BATCH);
  yield* buildDiseaseDocuments(tx, names, CORPUS_READ_BATCH);
  yield* buildFoodDocuments(tx, names, CORPUS_READ_BATCH);
}
