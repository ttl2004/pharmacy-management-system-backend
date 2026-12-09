import { Prisma } from '@prisma/client';
import { CLINICAL_SECTIONS } from '../corpus-section-catalog';
import { SQL_HDSD_NOT_BLANK_PATTERN } from '../hdsd-raw-text';

export type CorpusTx = Prisma.TransactionClient;

export interface DrugIngredientMapping {
  order: number;
  name: string | null;
  ddinterId: string | null;
  ddinterDrug: string | null;
  needsReview: boolean;
}

export interface DrugCorpusRow {
  id: string;
  name: string;
  registrationNumber: string | null;
  registeredAt: Date | null;
  registrationExpiresAt: Date | null;
  drugGroup: string | null;
  isPrescription: boolean;
  specialControlType: number;
  ingredients: string | null;
  strength: string | null;
  manufacturerName: string | null;
  countryOfOrigin: string | null;
  dosageFormText: string | null;
  /** Khoá = `drugColumn` trong danh mục mục lâm sàng. */
  clinical: Record<string, string | null>;
  mappings: DrugIngredientMapping[];
  productIds: string[];
  /** Tờ HDSD mới nhất đã có `finalFields` (field đã tách và chốt) - nguồn cho các mục lâm sàng. */
  leaflet: { version: number; finalFields: Record<string, string> } | null;
  /**
   * Tờ HDSD mới nhất có text thật (approvedText hoặc rawText), kể cả khi chưa có `finalFields` - nguồn cho mục
   * `hdsd_goc` (PHA-86). Có thể là version khác với `leaflet`.
   */
  hdsd: { version: number; approvedText: string | null; rawText: string | null } | null;
}

type RawRow = Omit<DrugCorpusRow, 'clinical' | 'mappings' | 'productIds'> &
  Record<string, unknown> & { mappings: DrugIngredientMapping[] | null; productIds: string[] | null };

// Tên cột là hằng số trong code, không nhận dữ liệu ngoài.
const CLINICAL_COLUMNS = Prisma.raw(CLINICAL_SECTIONS.map((s) => `d."${s.drugColumn}"`).join(', '));

// Cùng quy tắc "có nội dung" với `hasHdsdContent` và câu đếm trong corpus-expected-counts.query.ts.
const HDSD_TEXT_PATTERN = SQL_HDSD_NOT_BLANK_PATTERN;

const FIRST_ID ='00000000-0000-0000-0000-000000000000';

/** Đọc thuốc ACTIVE theo lô (keyset theo id), kèm ánh xạ DDInter, sản phẩm và tờ HDSD mới nhất đã gắn. */
export async function* readDrugCorpusRows(tx: CorpusTx, batchSize: number): AsyncGenerator<DrugCorpusRow[]> {
  let afterId = FIRST_ID;
  for (;;) {
    const rows = await tx.$queryRaw<RawRow[]>(Prisma.sql`
      SELECT d.id::text AS id, d.name, d."registrationNumber", d."registeredAt", d."registrationExpiresAt",
        d."drugGroup", d."isPrescription", d."specialControlType"::int AS "specialControlType", d.ingredients,
        d.strength, d."manufacturerName", d."countryOfOrigin", d."dosageFormText", ${CLINICAL_COLUMNS},
        (SELECT json_agg(json_build_object('order', m.ingredient_order, 'name', m.ingredient_name,
            'ddinterId', m.ddinter_id, 'ddinterDrug', m.ddinter_drug, 'needsReview', m.needs_review)
          ORDER BY m.ingredient_order)
          FROM national_drug_ddinter_mapping m
          WHERE m.registration_number = d."registrationNumber" AND m.ingredient_order <> 0) AS mappings,
        (SELECT array_agg(p.id::text ORDER BY p.id) FROM products p
          WHERE p."drugId" = d.id AND p."isDeleted" = false) AS "productIds",
        (SELECT json_build_object('version', v.version, 'finalFields', v."finalFields")
          FROM drug_leaflet_versions v
          WHERE v."drugId" = d.id AND v."finalFields" IS NOT NULL
          ORDER BY v.version DESC LIMIT 1) AS leaflet,
        (SELECT json_build_object('version', v.version, 'approvedText', v."approvedText", 'rawText', v."rawText")
          FROM drug_leaflet_versions v
          WHERE v."drugId" = d.id
            AND (COALESCE(v."approvedText", '') ~ ${HDSD_TEXT_PATTERN} OR COALESCE(v."rawText", '') ~ ${HDSD_TEXT_PATTERN})
          ORDER BY v.version DESC LIMIT 1) AS hdsd
      FROM drugs d
      WHERE d.status = 'ACTIVE' AND d."isDeleted" = false AND d.id > ${afterId}::uuid
      ORDER BY d.id
      LIMIT ${batchSize}
    `);
    if (!rows.length) return;
    afterId = rows[rows.length - 1].id;
    yield rows.map(toDrugCorpusRow);
  }
}

function toDrugCorpusRow(row: RawRow): DrugCorpusRow {
  return {
    ...row,
    clinical: Object.fromEntries(CLINICAL_SECTIONS.map((s) => [s.drugColumn, row[s.drugColumn] as string | null])),
    mappings: row.mappings ?? [],
    productIds: row.productIds ?? [],
  };
}
