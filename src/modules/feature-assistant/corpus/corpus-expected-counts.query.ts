import { Prisma } from '@prisma/client';
import type { CorpusDocCounts } from './corpus-document.types';
import { SQL_NOT_BLANK_PATTERN } from './corpus-text-presence';
import { SQL_HDSD_NOT_BLANK_PATTERN } from './hdsd-raw-text';

/**
 * Số tài liệu phải có, đếm bằng câu SQL viết RIÊNG (không dùng chung code với builder) để bắt export bị thiếu.
 * Điều kiện phạm vi phải đổi cùng lúc với builder.
 */
export async function countExpectedDocuments(tx: Prisma.TransactionClient): Promise<CorpusDocCounts> {
  const clinical: [string, string | null][] = [
    ['indications', 'chi_dinh'],
    ['dosage', 'lieu_dung_cach_dung'],
    ['contraindications', 'chong_chi_dinh'],
    ['warnings', 'than_trong'],
    ['effects', null],
    ['sideEffects', 'tac_dung_khong_mong_muon'],
    ['interactions', 'tuong_tac_thuoc'],
    ['pregnancyLactation', 'phu_nu_co_thai_cho_con_bu'],
    ['overdose', 'qua_lieu'],
    ['storage', 'bao_quan'],
    ['shelfLife', 'han_dung'],
  ];
  const filled = (expr: string) => `COALESCE(${expr}, '') ~ '${SQL_NOT_BLANK_PATTERN}'`;
  const sectionSum = Prisma.raw(
    clinical
      .map(([column, key]) => {
        const condition = [filled(`d."${column}"`), ...(key ? [filled(`l.fields->>'${key}'`)] : [])].join(' OR ');
        return `(CASE WHEN ${condition} THEN 1 ELSE 0 END)`;
      })
      .join(' + '),
  );

  // Mục `hdsd_goc` (PHA-86): thuốc có tờ HDSD với approvedText hoặc rawText chứa ký tự thật (cùng quy tắc
  // `hasHdsdContent`), không cần tờ đã có `finalFields`.
  const hdsdFilled = (expr: string) => `COALESCE(${expr}, '') ~ '${SQL_HDSD_NOT_BLANK_PATTERN}'`;
  const hdsdGocFilled = Prisma.raw(`${hdsdFilled('"approvedText"')} OR ${hdsdFilled('"rawText"')}`);

  const [row] = await tx.$queryRaw<Record<keyof CorpusDocCounts, bigint>[]>`
    WITH latest_leaflet AS (
      SELECT DISTINCT ON ("drugId") "drugId", "finalFields" AS fields
      FROM drug_leaflet_versions
      WHERE "drugId" IS NOT NULL AND "finalFields" IS NOT NULL
      ORDER BY "drugId", version DESC
    ), latest_hdsd AS (
      SELECT DISTINCT ON ("drugId") "drugId"
      FROM drug_leaflet_versions
      WHERE "drugId" IS NOT NULL AND (${hdsdGocFilled})
      ORDER BY "drugId", version DESC
    ), scope AS (
      SELECT * FROM drugs WHERE status = 'ACTIVE' AND "isDeleted" = false
    )
    SELECT
      (SELECT count(*) FROM scope) AS drug_overview,
      (SELECT COALESCE(sum(${sectionSum}), 0) FROM scope d LEFT JOIN latest_leaflet l ON l."drugId" = d.id)
        + (SELECT count(*) FROM scope d JOIN latest_hdsd h ON h."drugId" = d.id) AS drug_section,
      (SELECT count(*) FROM ddinter_interactions_final WHERE "Level" IN ('Major', 'Moderate', 'Minor')) AS ddinter_pair,
      (SELECT count(*) FROM (
        SELECT "DDInterID_A" AS id FROM ddinter_interactions_final WHERE "Level" = 'Unknown'
        UNION
        SELECT "DDInterID_B" FROM ddinter_interactions_final WHERE "Level" = 'Unknown'
      ) u) AS ddinter_unknown,
      (SELECT count(*) FROM drug_disease_interactions) AS ddinter_disease,
      (SELECT count(*) FROM drug_food_interactions) AS ddinter_food
  `;
  return Object.fromEntries(Object.entries(row).map(([type, count]) => [type, Number(count)])) as CorpusDocCounts;
}
