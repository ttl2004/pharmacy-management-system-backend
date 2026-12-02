import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { containsPattern } from 'src/common/utils/like-pattern.util';
import {
  countedGoodsCondition,
  goodsRegistrationNumbers,
  trimmedRegistrationNumber,
} from './goods-registration-filter.sql';

/** Mức độ theo hạng: chỉ số mảng = hạng (nặng hơn thì lớn hơn). */
export const LEVELS_BY_RANK = ['Unknown', 'Minor', 'Moderate', 'Major'] as const;

/** Một cặp hoạt chất nối thuốc đã chọn (`ownId`) với thuốc tương tác (`otherId`). */
export interface PartnerLink {
  ownId: string;
  otherId: string;
  interactionId: number;
}

export interface PartnerRow {
  registrationNumber: string;
  drugName: string;
  /** Mức cao nhất trong các cặp hoạt chất. */
  level: string;
  links: PartnerLink[];
}

export interface PartnerQuery {
  /** Số đăng ký của thuốc đã chọn (không tự liệt kê chính nó). */
  registrationNumber: string;
  /** Mã DDInter của các hoạt chất đã khớp của thuốc đã chọn. */
  ingredientIds: string[];
  goodsOnly: boolean;
  level?: string;
  search?: string;
  page: number;
  limit: number;
}

export interface ProductBrief {
  code: string;
  name: string;
}

interface PartnerSqlRow {
  registration_number: string;
  drug_name: string;
  rank: number;
  links: PartnerLink[];
}

const rankOf = (column: string) =>
  Prisma.raw(`CASE lower(btrim(${column})) WHEN 'major' THEN 3 WHEN 'moderate' THEN 2 WHEN 'minor' THEN 1 ELSE 0 END`);

/**
 * Tra thuốc tương tác với một thuốc: hoạt chất của thuốc → cặp hoạt chất (cả hai chiều) → thuốc chứa hoạt chất đối phương.
 * Gộp mỗi thuốc một dòng và phân trang ở DB; danh sách cặp của dòng chỉ lấy cho các thuốc thuộc trang đang xem.
 */
@Injectable()
export class InteractionDrugPairsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findPartnerPage(query: PartnerQuery): Promise<{ rows: PartnerRow[]; total: number }> {
    if (!query.ingredientIds.length) return { rows: [], total: 0 };
    const { page, limit } = query;
    const interactions = interactionsCte(query.ingredientIds);
    const grouped = groupedPartners(query);
    const rows = await this.prisma.$queryRaw<(PartnerSqlRow & { total: bigint })[]>(Prisma.sql`
      WITH ${interactions},
      page AS (
        SELECT g.*, count(*) OVER () AS total FROM (${grouped}) g
        ORDER BY g.rank DESC, g.drug_name, g.registration_number
        LIMIT ${limit} OFFSET ${(page - 1) * limit}
      )
      SELECT p.registration_number, p.drug_name, p.rank, p.total,
             (SELECT json_agg(DISTINCT jsonb_build_object(
                       'ownId', ix.own_id, 'otherId', ix.other_id, 'interactionId', ix.interaction_id))
              FROM national_drug_ddinter_mapping m
              JOIN ix ON ix.other_id = m.ddinter_id
              WHERE m.registration_number = p.registration_number AND m.ingredient_order <> 0) AS links
      FROM page p
      ORDER BY p.rank DESC, p.drug_name, p.registration_number`);

    let total = rows.length ? Number(rows[0].total) : 0;
    // Trang vượt quá cuối không có dòng nào để mang tổng → đếm riêng.
    if (!rows.length && page > 1) {
      const counted = await this.prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`
        WITH ${interactions} SELECT count(*) AS count FROM (${grouped}) g`);
      total = Number(counted[0].count);
    }
    return {
      rows: rows.map((r) => ({
        registrationNumber: r.registration_number,
        drugName: r.drug_name,
        level: LEVELS_BY_RANK[r.rank],
        links: r.links,
      })),
      total,
    };
  }

  /** Hàng hoá được tính ứng với từng số đăng ký, sắp theo mã hàng. */
  async findProductsByRegistrationNumbers(numbers: string[]): Promise<Map<string, ProductBrief[]>> {
    const byNumber = new Map<string, ProductBrief[]>();
    if (!numbers.length) return byNumber;
    const rows = await this.prisma.$queryRaw<(ProductBrief & { reg: string })[]>(Prisma.sql`
      SELECT ${trimmedRegistrationNumber} AS reg, p.code, p.name
      FROM products p JOIN drugs d ON d.id = p."drugId"
      WHERE ${countedGoodsCondition} AND ${trimmedRegistrationNumber} = ANY(${numbers}::text[])
      ORDER BY p.code`);
    for (const { reg, code, name } of rows) {
      const list = byNumber.get(reg) ?? [];
      list.push({ code, name });
      byNumber.set(reg, list);
    }
    return byNumber;
  }
}

/**
 * CTE `ix`: mỗi (hoạt chất của mình, hoạt chất đối phương) một dòng, tra cả hai chiều vì nguồn chỉ lưu một chiều. Cùng
 * một hoạt chất không phải tương tác.
 */
function interactionsCte(ingredientIds: string[]): Prisma.Sql {
  const rank = rankOf('x."Level"');
  return Prisma.sql`
    src AS (SELECT unnest(${ingredientIds}::text[]) AS id),
    ix AS (
      SELECT DISTINCT ON (own_id, other_id) own_id, other_id, interaction_id, rank
      FROM (
        SELECT s.id AS own_id, x."DDInterID_B" AS other_id, x."InteractionID" AS interaction_id, ${rank} AS rank
        FROM src s JOIN ddinter_interactions_final x ON x."DDInterID_A" = s.id
        UNION ALL
        SELECT s.id, x."DDInterID_A", x."InteractionID", ${rank}
        FROM src s JOIN ddinter_interactions_final x ON x."DDInterID_B" = s.id
      ) u
      WHERE own_id <> other_id
      ORDER BY own_id, other_id, interaction_id DESC
    )`;
}

/** Mỗi thuốc tương tác một dòng kèm hạng cao nhất; lọc hàng hoá, từ khoá và mức độ. */
function groupedPartners({ registrationNumber, goodsOnly, search, level }: PartnerQuery): Prisma.Sql {
  const filters = [Prisma.sql`m.ingredient_order <> 0`, Prisma.sql`m.registration_number <> ${registrationNumber}`];
  if (goodsOnly) filters.push(Prisma.sql`m.registration_number IN (${goodsRegistrationNumbers})`);
  if (search) {
    const like = containsPattern(search);
    filters.push(Prisma.sql`(m.registration_number ILIKE ${like} OR m.drug_name ILIKE ${like})`);
  }
  const wanted = (LEVELS_BY_RANK as readonly string[]).indexOf(level ?? '');
  const having = wanted >= 0 ? Prisma.sql`HAVING max(ix.rank) = ${wanted}` : Prisma.empty;
  return Prisma.sql`
    SELECT m.registration_number, min(m.drug_name) AS drug_name, max(ix.rank) AS rank
    FROM ix JOIN national_drug_ddinter_mapping m ON m.ddinter_id = ix.other_id
    WHERE ${Prisma.join(filters, ' AND ')}
    GROUP BY m.registration_number
    ${having}`;
}
