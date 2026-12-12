import { SIMPLE_FIELD_MAP, type LeafletDrugFields } from '../drug-leaflet/ocr-field-mapping';
import type { DrugLeafletLevel } from './dtos/drug.query';

/** 12 trường tờ HDSD trả ra chi tiết thuốc (CSDL đã có số đăng ký, tên, hoạt chất, hàm lượng, hãng SX nên không lấy). */
export const LEAFLET_VIEW_FIELDS = [
  'dosageFormText',
  'packagingSpec',
  'indications',
  'contraindications',
  'dosage',
  'sideEffects',
  'warnings',
  'storage',
  'interactions',
  'pregnancyLactation',
  'overdose',
  'shelfLife',
] as const satisfies ReadonlyArray<keyof LeafletDrugFields>;

export type LeafletViewField = (typeof LEAFLET_VIEW_FIELDS)[number];
export type LeafletViewFields = Record<LeafletViewField, string | null>;

export interface DrugUnitView {
  position: number;
  code: string;
  name: string;
  gtin: string | null;
}

export interface DrugLeafletView {
  version: number | null;
  attachedAt: Date | null;
  fields: LeafletViewFields;
}

/** Dòng version cao nhất có `finalFields` của một thuốc (kết quả `DISTINCT ON`). */
export interface LatestExtractedRow {
  drugId: string;
  version: number | null;
  attachedAt: Date | null;
  finalFields: unknown;
}

export interface DrugPackagingRow {
  drugId: string;
  position: number;
  nationalUnitCode: string;
  gtin: string | null;
  nationalUnit: { name: string };
}

function blankToNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** Đơn vị theo `position` tăng; tên đơn vị quốc gia rỗng thì dùng mã. */
export function toUnitViews(rows: readonly DrugPackagingRow[]): DrugUnitView[] {
  return [...rows]
    .sort((a, b) => a.position - b.position)
    .map((row) => ({
      position: row.position,
      code: row.nationalUnitCode,
      name: row.nationalUnit.name?.trim() || row.nationalUnitCode,
      gtin: row.gtin,
    }));
}

/** `finalFields` (khoá OCR) -> 12 tên trường; ánh xạ lấy từ `SIMPLE_FIELD_MAP`, trường trống/thiếu -> null. */
export function toLeafletFields(finalFields: unknown): LeafletViewFields {
  const source = finalFields && typeof finalFields === 'object' ? (finalFields as Record<string, unknown>) : {};
  const fields = Object.fromEntries(LEAFLET_VIEW_FIELDS.map((name) => [name, null])) as LeafletViewFields;
  for (const [key, column] of SIMPLE_FIELD_MAP) {
    if ((LEAFLET_VIEW_FIELDS as readonly string[]).includes(column)) {
      fields[column as LeafletViewField] = blankToNull(source[key]);
    }
  }
  return fields;
}

export function toLeafletView(row: LatestExtractedRow | undefined): DrugLeafletView | null {
  if (!row) return null;
  return { version: row.version, attachedAt: row.attachedAt, fields: toLeafletFields(row.finalFields) };
}

/** Quy cách đóng gói từ HDSD cho danh sách; chuỗi rỗng -> null. */
export function toPackagingSpec(row: LatestExtractedRow | undefined): string | null {
  return row ? toLeafletFields(row.finalFields).packagingSpec : null;
}

const LEVEL_BY_CODE: readonly DrugLeafletLevel[] = ['EXTRACTED', 'ATTACHED', 'NONE'];

/** Cột `drugs."leafletLevel"` (0 EXTRACTED, 1 ATTACHED, 2 NONE; do trigger duy trì) -> tên cấp độ. */
export function toLeafletLevel(code: number): DrugLeafletLevel {
  return LEVEL_BY_CODE[code] ?? 'NONE';
}
