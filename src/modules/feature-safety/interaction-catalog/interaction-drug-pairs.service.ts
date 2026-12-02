import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { type DrugPairsQuery, PAIR_LEVELS } from './dtos/interaction-catalog.dto';
import { InteractionCatalogRepository, type MappingIngredient, type PairItem } from './interaction-catalog.repository';
import {
  InteractionDrugPairsRepository,
  LEVELS_BY_RANK,
  type PartnerLink,
  type PartnerRow,
  type ProductBrief,
} from './interaction-drug-pairs.repository';
import { pairKey } from './interaction-note-key';
import { type NoteView, pairHash, toNoteView } from './interaction-note-view';

export interface DrugPairInteraction {
  /** Hoạt chất của thuốc đã chọn (tên DDInter). */
  ingredientA: string;
  /** Hoạt chất của thuốc tương tác. */
  ingredientB: string;
  level: string;
  interaction: string | null;
  management: string | null;
  noteKey: string;
  note: NoteView | null;
}

export interface DrugPairHit {
  registrationNumber: string;
  drugName: string;
  level: string;
  interactions: DrugPairInteraction[];
  /** Hàng hoá ứng với thuốc này; rỗng khi không bật `goodsOnly`. */
  products: ProductBrief[];
}

export interface DrugPairsPage {
  drug: { registrationNumber: string; drugName: string; ingredients: MappingIngredient[]; inGoods: boolean };
  hits: DrugPairHit[];
  total: number;
  page: number;
  totalPages: number;
  limit: number;
}

const rankOfLevel = (level: string) =>
  Math.max(
    0,
    LEVELS_BY_RANK.findIndex((l) => l.toLowerCase() === level.trim().toLowerCase()),
  );

/** Tra thuốc tương tác với một thuốc đã chọn (chỉ đọc); ghi chú lấy theo cặp hoạt chất. */
@Injectable()
export class InteractionDrugPairsService {
  constructor(
    private readonly repo: InteractionDrugPairsRepository,
    private readonly catalog: InteractionCatalogRepository,
    private readonly prisma: PrismaService,
  ) {}

  async list(query: DrugPairsQuery): Promise<DrugPairsPage> {
    const selected = await this.catalog.findMapping(query.registrationNumber.trim());
    if (!selected) {
      throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Thuốc không có trong dữ liệu ánh xạ' });
    }
    const ingredientIds = [
      ...new Set(selected.ingredients.flatMap((i) => (i.order !== 0 && i.ddinterId ? [i.ddinterId.trim()] : []))),
    ];
    const level = query.level?.trim();
    const goodsOnly = query.goodsOnly === true;
    const { rows, total } = await this.repo.findPartnerPage({
      registrationNumber: selected.registrationNumber,
      ingredientIds,
      goodsOnly,
      level: level && (PAIR_LEVELS as readonly string[]).includes(level) ? level : undefined,
      search: query.search?.trim() || undefined,
      page: query.page,
      limit: query.limit,
    });
    const selectedNumber = selected.registrationNumber.trim();
    const [products, interactionsOf] = await Promise.all([
      this.repo.findProductsByRegistrationNumbers([
        selectedNumber,
        ...(goodsOnly ? rows.map((r) => r.registrationNumber.trim()) : []),
      ]),
      this.loadInteractions(rows),
    ]);
    return {
      drug: { ...selected, inGoods: products.has(selectedNumber) },
      hits: rows.map((row) => ({
        registrationNumber: row.registrationNumber,
        drugName: row.drugName,
        level: row.level,
        interactions: interactionsOf(row.links),
        products: goodsOnly ? (products.get(row.registrationNumber.trim()) ?? []) : [],
      })),
      total,
      page: query.page,
      totalPages: Math.ceil(total / query.limit),
      limit: query.limit,
    };
  }

  /** Nội dung và ghi chú của mọi cặp hoạt chất trong trang, mỗi loại một truy vấn (không N+1). */
  private async loadInteractions(rows: PartnerRow[]): Promise<(links: PartnerLink[]) => DrugPairInteraction[]> {
    const links = rows.flatMap((r) => r.links);
    const ids = [...new Set(links.map((l) => l.interactionId))];
    const keys = [...new Set(links.map((l) => pairKey(l.ownId, l.otherId)))];
    const [sources, notes] = await Promise.all([
      this.prisma.ddinterInteraction.findMany({ where: { id: { in: ids } } }),
      this.prisma.interactionNote.findMany({ where: { kind: 'PAIR', refKey: { in: keys } } }),
    ]);
    const sourceById = new Map<number, PairItem>(sources.map((s) => [s.id, s]));
    const noteByKey = new Map(notes.map((n) => [n.refKey, n]));

    return (rowLinks) =>
      // Cả hai thuốc cùng chứa X và Y thì cặp X-Y đến theo hai chiều; mỗi cặp hoạt chất chỉ hiện một lần.
      [...new Map(rowLinks.map((l) => [pairKey(l.ownId, l.otherId), l])).values()]
        .flatMap((link) => {
          const source = sourceById.get(link.interactionId);
          if (!source) return [];
          const ownIsA = source.ddinterIdA.trim() === link.ownId.trim();
          const noteKey = pairKey(link.ownId, link.otherId);
          const note = noteByKey.get(noteKey);
          return [
            {
              ingredientA: ownIsA ? source.drugA : source.drugB,
              ingredientB: ownIsA ? source.drugB : source.drugA,
              level: source.level,
              interaction: source.interaction,
              management: source.management,
              noteKey,
              note: note ? toNoteView(note, pairHash(source)) : null,
            },
          ];
        })
        .sort(
          (a, b) =>
            rankOfLevel(b.level) - rankOfLevel(a.level) ||
            a.ingredientA.localeCompare(b.ingredientA) ||
            a.ingredientB.localeCompare(b.ingredientB),
        );
  }
}
