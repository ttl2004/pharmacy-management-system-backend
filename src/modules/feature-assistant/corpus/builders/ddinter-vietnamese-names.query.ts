import type { VietnameseNameMap } from '../ddinter-document-text';
import type { CorpusTx } from './drug-corpus-rows.query';

/** 3 tên tiếng Việt xuất hiện nhiều nhất trong ánh xạ cho mỗi hoạt chất DDInter, bỏ tên trùng tên DDInter. */
export async function loadVietnameseNames(tx: CorpusTx): Promise<VietnameseNameMap> {
  const rows = await tx.$queryRaw<{ ddinterId: string; name: string }[]>`
    WITH counted AS (
      SELECT ddinter_id, lower(btrim(ingredient_name)) AS key, count(*) AS uses,
        (array_agg(btrim(ingredient_name) ORDER BY registration_number, ingredient_order))[1] AS name
      FROM national_drug_ddinter_mapping
      WHERE ingredient_order <> 0 AND ddinter_id IS NOT NULL AND btrim(ingredient_name) <> ''
        AND (ddinter_drug IS NULL OR lower(btrim(ingredient_name)) <> lower(btrim(ddinter_drug)))
      GROUP BY ddinter_id, lower(btrim(ingredient_name))
    ), ranked AS (
      SELECT ddinter_id, name, row_number() OVER (PARTITION BY ddinter_id ORDER BY uses DESC, key) AS position
      FROM counted
    )
    SELECT ddinter_id AS "ddinterId", name FROM ranked WHERE position <= 3 ORDER BY ddinter_id, position
  `;
  const names: VietnameseNameMap = new Map();
  for (const { ddinterId, name } of rows) {
    const list = names.get(ddinterId);
    if (list) list.push(name);
    else names.set(ddinterId, [name]);
  }
  return names;
}
