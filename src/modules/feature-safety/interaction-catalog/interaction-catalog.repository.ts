import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { containsPattern, escapeLike } from 'src/common/utils/like-pattern.util';
import { goodsRegistrationNumbers } from './goods-registration-filter.sql';

export interface DrugItem {
  ddinterId: string;
  name: string;
}

export interface PairItem {
  id: number;
  ddinterIdA: string;
  drugA: string;
  ddinterIdB: string;
  drugB: string;
  level: string;
  interaction: string | null;
  management: string | null;
}

export interface DiseaseItem {
  id: number;
  drugId: string;
  drugName: string;
  level: number | null;
  severity: string;
  diseaseName: string;
  description: string | null;
  references: string | null;
  /** Thứ tự trong nhóm trùng (cùng thuốc + tên bệnh), tính theo id nguồn, bắt đầu từ 1. */
  dup: number;
}

export interface FoodItem {
  id: number;
  drugId: string;
  drugName: string;
  level: number | null;
  severity: string;
  foodName: string;
  description: string | null;
  management: string | null;
  mechanism: string | null;
  references: string | null;
  dup: number;
}

export interface MappingIngredient {
  order: number;
  name: string | null;
  ddinterId: string | null;
  ddinterDrug: string | null;
  needsReview: boolean;
}

/** Một thuốc (số đăng ký) cùng toàn bộ hoạt chất của nó, theo thứ tự trong nguồn. */
export interface MappingItem {
  registrationNumber: string;
  drugName: string;
  ingredients: MappingIngredient[];
}

export interface Paging {
  page: number;
  limit: number;
  search?: string;
  level?: string;
  /** Chỉ thuốc có trong hàng hoá (danh sách ánh xạ). */
  goodsOnly?: boolean;
}

export interface PageRows<T> {
  rows: T[];
  total: number;
}

type ItemTable = 'drug_disease_interactions' | 'drug_food_interactions';

/**
 * Đọc các bảng danh mục tương tác và bảng ánh xạ (chỉ đọc). Danh sách phân trang ở DB (LIMIT/OFFSET) — bảng cặp có 235 nghìn dòng nên
 * không bao giờ kéo cả bảng về. Thuốc–bệnh / thuốc–thức ăn dùng `row_number()` trên TOÀN nhóm trùng để ra `dup`
 * ổn định, rồi mới lọc/phân trang.
 */
@Injectable()
export class InteractionCatalogRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listDrugs({ page, limit, search }: Paging): Promise<PageRows<DrugItem>> {
    const where: Prisma.DdinterDrugWhereInput = search
      ? {
          OR: [
            { name: { contains: escapeLike(search), mode: 'insensitive' } },
            { ddinterId: { contains: escapeLike(search), mode: 'insensitive' } },
          ],
        }
      : {};
    const [rows, total] = await Promise.all([
      this.prisma.ddinterDrug.findMany({
        where,
        orderBy: [{ name: 'asc' }, { ddinterId: 'asc' }],
        take: limit,
        skip: (page - 1) * limit,
      }),
      this.prisma.ddinterDrug.count({ where }),
    ]);
    return { rows, total };
  }

  async listPairs({ page, limit, search, level }: Paging): Promise<PageRows<PairItem>> {
    const where: Prisma.DdinterInteractionWhereInput = {
      ...(level ? { level } : {}),
      ...(search
        ? {
            OR: [
              { drugA: { contains: escapeLike(search), mode: 'insensitive' } },
              { drugB: { contains: escapeLike(search), mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.ddinterInteraction.findMany({
        where,
        orderBy: { id: 'asc' },
        take: limit,
        skip: (page - 1) * limit,
      }),
      this.prisma.ddinterInteraction.count({ where }),
    ]);
    return { rows, total };
  }

  /**
   * Ánh xạ số đăng ký thuốc → hoạt chất DDInter, GỘP MỖI THUỐC MỘT DÒNG (54 nghìn thuốc / 87 nghìn dòng nguồn; chỉ đọc, POS
   * vẫn tra bảng này như cũ). Tìm khớp nếu số đăng ký / tên thuốc / BẤT KỲ hoạt chất nào khớp; trạng thái tính trên TẤT CẢ
   * hoạt chất của thuốc: MATCHED = hoạt chất nào cũng đã có mã DDInter, UNMATCHED = còn ít nhất một hoạt chất chưa khớp,
   * REVIEW = có hoạt chất cần xem lại. Phân trang theo thuốc: chọn trang số đăng ký trước, rồi mới lấy hoạt chất của chúng.
   */
  async listMappings({ page, limit, search, level, goodsOnly }: Paging): Promise<PageRows<MappingItem>> {
    const filters: Prisma.Sql[] = [];
    if (search) {
      const like = containsPattern(search);
      filters.push(Prisma.sql`registration_number IN (
          SELECT registration_number FROM national_drug_ddinter_mapping
          WHERE registration_number ILIKE ${like} OR drug_name ILIKE ${like} OR ingredient_name ILIKE ${like})`);
    }
    if (goodsOnly) filters.push(Prisma.sql`registration_number IN (${goodsRegistrationNumbers})`);
    const where = filters.length ? Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}` : Prisma.empty;
    const having =
      level === 'MATCHED'
        ? Prisma.sql`HAVING NOT bool_or(ddinter_id IS NULL)`
        : level === 'UNMATCHED'
          ? Prisma.sql`HAVING bool_or(ddinter_id IS NULL)`
          : level === 'REVIEW'
            ? Prisma.sql`HAVING bool_or(needs_review)`
            : Prisma.empty;
    const [rows, countRows] = await Promise.all([
      this.prisma.$queryRaw<MappingSqlRow[]>(Prisma.sql`
        WITH page AS (
          SELECT registration_number FROM national_drug_ddinter_mapping
          ${where}
          GROUP BY registration_number
          ${having}
          ORDER BY registration_number
          LIMIT ${limit} OFFSET ${(page - 1) * limit}
        )
        SELECT m.registration_number, m.ingredient_order, m.drug_name, m.ingredient_name,
               m.ddinter_id, m.ddinter_drug, m.needs_review
        FROM national_drug_ddinter_mapping m
        JOIN page p ON p.registration_number = m.registration_number
        ORDER BY m.registration_number, m.ingredient_order`),
      this.prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`
        SELECT count(*) AS count FROM (
          SELECT 1 FROM national_drug_ddinter_mapping ${where} GROUP BY registration_number ${having}
        ) x`),
    ]);
    return { rows: groupMappings(rows), total: Number(countRows[0].count) };
  }

  listDiseases(paging: Paging): Promise<PageRows<DiseaseItem>> {
    return this.listItems<DiseaseItem>('drug_disease_interactions', 'disease_name', paging, [
      'description',
      '"references"',
    ]);
  }

  listFoods(paging: Paging): Promise<PageRows<FoodItem>> {
    return this.listItems<FoodItem>('drug_food_interactions', 'food_name', paging, [
      'description',
      'management',
      'mechanism',
      '"references"',
    ]);
  }

  /** Dòng `n`-th của nhóm (thuốc, tên) hoặc null — để kiểm khoá ghi chú còn trỏ tới dòng có thật. */
  async findItemSource(
    table: ItemTable,
    drugId: string,
    name: string,
    n: number,
  ): Promise<{ texts: (string | null)[]; severity: string } | null> {
    const nameCol = table === 'drug_disease_interactions' ? 'disease_name' : 'food_name';
    const textCols =
      table === 'drug_disease_interactions' ? ['description'] : ['description', 'management', 'mechanism'];
    const selectCols = [...textCols, 'severity'];
    const rows = await this.prisma.$queryRaw<Record<string, string | null>[]>(
      Prisma.sql`
        SELECT ${Prisma.raw(selectCols.join(', '))}
        FROM ${Prisma.raw(table)}
        WHERE drug_id = ${drugId} AND ${Prisma.raw(nameCol)} = ${name}
        ORDER BY id
        OFFSET ${n - 1} LIMIT 1`,
    );
    return rows[0] ? { texts: textCols.map((c) => rows[0][c]), severity: rows[0].severity ?? '' } : null;
  }

  /** Trong các số đăng ký này, số nào còn ở bảng ánh xạ. */
  async existingMappingKeys(registrationNumbers: string[]): Promise<Set<string>> {
    if (!registrationNumbers.length) return new Set();
    const rows = await this.prisma.$queryRaw<{ reg: string }[]>(Prisma.sql`
      SELECT DISTINCT registration_number AS reg FROM national_drug_ddinter_mapping
      WHERE registration_number = ANY(${registrationNumbers}::text[])`);
    return new Set(rows.map((r) => r.reg.trim()));
  }

  /** Trong các mã này, mã nào còn ở danh sách hoạt chất. */
  async existingDrugIds(ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.prisma.ddinterDrug.findMany({
      where: { ddinterId: { in: ids } },
      select: { ddinterId: true },
    });
    return new Set(rows.map((r) => r.ddinterId));
  }

  /** Trong các cặp (A,B) này, cặp nào còn ở bảng tương tác (khớp cả hai chiều). Trả về khoá `A|B` đã sắp. */
  async existingPairKeys(pairs: [string, string][]): Promise<Set<string>> {
    if (!pairs.length) return new Set();
    const as = pairs.map(([a]) => a);
    const bs = pairs.map(([, b]) => b);
    const rows = await this.prisma.$queryRaw<{ a: string; b: string }[]>(Prisma.sql`
      SELECT x."DDInterID_A" AS a, x."DDInterID_B" AS b
      FROM unnest(${as}::text[], ${bs}::text[]) AS t(a, b)
      JOIN ddinter_interactions_final x ON x."DDInterID_A" = t.a AND x."DDInterID_B" = t.b
      UNION ALL
      SELECT x."DDInterID_A", x."DDInterID_B"
      FROM unnest(${as}::text[], ${bs}::text[]) AS t(a, b)
      JOIN ddinter_interactions_final x ON x."DDInterID_A" = t.b AND x."DDInterID_B" = t.a`);
    return new Set(rows.map((r) => [r.a, r.b].sort().join('|')));
  }

  /** Các bộ (thuốc, tên, thứ tự trong nhóm trùng) còn tồn tại, dạng `drugId|tên|n`. Chỉ đọc nhóm của những thuốc cần xét. */
  async existingItemKeys(table: ItemTable, drugIds: string[]): Promise<Set<string>> {
    if (!drugIds.length) return new Set();
    const nameCol = Prisma.raw(table === 'drug_disease_interactions' ? 'disease_name' : 'food_name');
    const rows = await this.prisma.$queryRaw<{ drug_id: string; name: string; dup: number }[]>(Prisma.sql`
      SELECT drug_id, ${nameCol} AS name,
             row_number() OVER (PARTITION BY drug_id, ${nameCol} ORDER BY id)::int AS dup
      FROM ${Prisma.raw(table)}
      WHERE drug_id = ANY(${drugIds}::text[])`);
    return new Set(rows.map((r) => [r.drug_id.trim(), r.name, r.dup].join('|')));
  }

  findDrug(ddinterId: string): Promise<DrugItem | null> {
    return this.prisma.ddinterDrug.findUnique({ where: { ddinterId } });
  }

  async findMapping(registrationNumber: string): Promise<MappingItem | null> {
    const rows = await this.prisma.nationalDrugDdinterMapping.findMany({
      where: { registrationNumber },
      orderBy: { ingredientOrder: 'asc' },
      select: {
        registrationNumber: true,
        ingredientOrder: true,
        drugName: true,
        ingredientName: true,
        ddinterId: true,
        ddinterDrug: true,
        needsReview: true,
      },
    });
    return (
      groupMappings(
        rows.map((r) => ({
          registration_number: r.registrationNumber,
          ingredient_order: r.ingredientOrder,
          drug_name: r.drugName,
          ingredient_name: r.ingredientName,
          ddinter_id: r.ddinterId,
          ddinter_drug: r.ddinterDrug,
          needs_review: r.needsReview,
        })),
      )[0] ?? null
    );
  }

  findPair(idA: string, idB: string): Promise<PairItem | null> {
    return this.prisma.ddinterInteraction.findFirst({
      where: {
        OR: [
          { ddinterIdA: idA, ddinterIdB: idB },
          { ddinterIdA: idB, ddinterIdB: idA },
        ],
      },
    });
  }

  private async listItems<T>(
    table: ItemTable,
    nameCol: 'disease_name' | 'food_name',
    { page, limit, search, level }: Paging,
    textCols: string[],
  ): Promise<PageRows<T>> {
    const filters: Prisma.Sql[] = [];
    if (level) filters.push(Prisma.sql`x.severity = ${level}`);
    if (search) {
      const like = containsPattern(search);
      filters.push(Prisma.sql`(x.drug_name ILIKE ${like} OR x.${Prisma.raw(nameCol)} ILIKE ${like})`);
    }
    const where = filters.length ? Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}` : Prisma.empty;
    const t = Prisma.raw(table);
    const nameSql = Prisma.raw(nameCol);
    const cols = Prisma.raw(textCols.map((c) => `x.${c}`).join(', '));
    const [rows, countRows] = await Promise.all([
      this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT * FROM (
          SELECT x.id, x.drug_id, x.drug_name, x.level, x.severity, x.${nameSql}, ${cols},
                 row_number() OVER (PARTITION BY x.drug_id, x.${nameSql} ORDER BY x.id)::int AS dup
          FROM ${t} x
        ) x
        ${where}
        ORDER BY x.id
        LIMIT ${limit} OFFSET ${(page - 1) * limit}`),
      this.prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`SELECT count(*) AS count FROM ${t} x ${where}`),
    ]);
    return { rows: rows.map(camelize) as T[], total: Number(countRows[0].count) };
  }
}

/** snake_case → camelCase cho kết quả SQL thô. */
function camelize(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = value;
  }
  return out;
}

interface MappingSqlRow {
  registration_number: string;
  ingredient_order: number;
  drug_name: string;
  ingredient_name: string | null;
  ddinter_id: string | null;
  ddinter_drug: string | null;
  needs_review: boolean;
}

/** Gộp các dòng đã sắp theo (số đăng ký, thứ tự) thành mỗi thuốc một phần tử; giữ thứ tự thuốc và hoạt chất. */
function groupMappings(rows: MappingSqlRow[]): MappingItem[] {
  const byReg = new Map<string, MappingItem>();
  for (const r of rows) {
    let item = byReg.get(r.registration_number);
    if (!item) {
      item = { registrationNumber: r.registration_number, drugName: r.drug_name, ingredients: [] };
      byReg.set(r.registration_number, item);
    }
    item.ingredients.push({
      order: r.ingredient_order,
      name: r.ingredient_name,
      ddinterId: r.ddinter_id,
      ddinterDrug: r.ddinter_drug,
      needsReview: r.needs_review,
    });
  }
  return [...byReg.values()];
}
