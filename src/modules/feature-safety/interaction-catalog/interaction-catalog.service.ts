import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import {
  type DiseaseItem,
  type DrugItem,
  type FoodItem,
  InteractionCatalogRepository,
  type MappingItem,
  type PairItem,
} from './interaction-catalog.repository';
import {
  ITEM_SEVERITIES,
  MAPPING_STATUSES,
  PAIR_LEVELS,
  type InteractionCatalogQuery,
  type SaveInteractionNoteRequest,
} from './dtos/interaction-catalog.dto';
import {
  drugKey,
  itemKey,
  mappingKey,
  type NoteKind,
  pairKey,
  parseItemKey,
  parsePairKey,
  sourceHash,
} from './interaction-note-key';

export interface NoteView {
  content: string;
  version: number;
  updatedById: string;
  updatedByName: string;
  updatedAt: Date;
  /** true = nội dung nguồn đã đổi kể từ lúc lưu ghi chú → nên xem lại. */
  stale: boolean;
}

export interface CatalogPage<T> {
  hits: (T & { noteKey: string; note: NoteView | null })[];
  total: number;
  page: number;
  totalPages: number;
  limit: number;
}

interface KeyedRow<T> {
  row: T;
  key: string;
  hash: string;
}

const hashes = {
  drug: (r: DrugItem) => sourceHash(r.name),
  pair: (r: PairItem) => sourceHash(r.level, r.interaction, r.management),
  disease: (r: DiseaseItem) => sourceHash(r.severity, r.description),
  food: (r: FoodItem) => sourceHash(r.severity, r.description, r.management, r.mechanism),
  // Kết quả ghép các hoạt chất là "nội dung" của một thuốc: đổi hoạt chất được ghép / trạng thái xem lại thì ghi chú cần được xem lại.
  mapping: (r: MappingItem) =>
    sourceHash(
      r.drugName,
      ...r.ingredients.flatMap((i) => [String(i.order), i.name, i.ddinterId, i.needsReview ? '1' : '0']),
    ),
};

@Injectable()
export class InteractionCatalogService {
  constructor(
    private readonly repo: InteractionCatalogRepository,
    private readonly prisma: PrismaService,
  ) {}

  async listDrugs(query: InteractionCatalogQuery) {
    const { rows, total } = await this.repo.listDrugs(this.paging(query));
    return this.page(
      'DRUG',
      query,
      total,
      rows.map((row) => ({ row, key: drugKey(row.ddinterId), hash: hashes.drug(row) })),
    );
  }

  async listPairs(query: InteractionCatalogQuery) {
    const { rows, total } = await this.repo.listPairs(this.paging(query, PAIR_LEVELS));
    return this.page(
      'PAIR',
      query,
      total,
      rows.map((row) => ({ row, key: pairKey(row.ddinterIdA, row.ddinterIdB), hash: hashes.pair(row) })),
    );
  }

  async listMappings(query: InteractionCatalogQuery) {
    const { rows, total } = await this.repo.listMappings(this.paging(query, MAPPING_STATUSES));
    return this.page(
      'MAPPING',
      query,
      total,
      rows.map((row) => ({ row, key: mappingKey(row.registrationNumber), hash: hashes.mapping(row) })),
    );
  }

  async listDiseases(query: InteractionCatalogQuery) {
    const { rows, total } = await this.repo.listDiseases(this.paging(query, ITEM_SEVERITIES));
    return this.page(
      'DISEASE',
      query,
      total,
      rows.map((row) => ({ row, key: itemKey(row.drugId, row.diseaseName, row.dup), hash: hashes.disease(row) })),
    );
  }

  async listFoods(query: InteractionCatalogQuery) {
    const { rows, total } = await this.repo.listFoods(this.paging(query, ITEM_SEVERITIES));
    return this.page(
      'FOOD',
      query,
      total,
      rows.map((row) => ({ row, key: itemKey(row.drugId, row.foodName, row.dup), hash: hashes.food(row) })),
    );
  }

  /**
   * Lưu / xoá ghi chú với khoá lạc quan: `expectedVersion` phải đúng bằng phiên bản hiện có (0 = chưa có ghi chú),
   * lệch → 1807 kèm người sửa gần nhất. Nội dung rỗng = xoá. Trả ghi chú sau khi lưu, hoặc null khi đã xoá.
   */
  async saveNote(dto: SaveInteractionNoteRequest, actor: RequestActor): Promise<NoteView | null> {
    const hash = await this.currentHash(dto.kind, dto.refKey);
    if (hash === null) {
      throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Dòng danh mục không còn tồn tại' });
    }
    const content = dto.content.trim();
    const where = { kind_refKey: { kind: dto.kind, refKey: dto.refKey } };
    const existing = await this.prisma.interactionNote.findUnique({ where });
    const currentVersion = existing?.version ?? 0;
    if (currentVersion !== dto.expectedVersion) throw this.conflict(existing);

    if (!existing) {
      if (content === '') return null;
      const author = await this.author(actor);
      try {
        const created = await this.prisma.interactionNote.create({
          data: { kind: dto.kind, refKey: dto.refKey, content, sourceHash: hash, updatedAt: new Date(), ...author },
        });
        return toView(created, hash);
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw this.conflict(await this.prisma.interactionNote.findUnique({ where }));
        }
        throw error;
      }
    }

    if (content === '') {
      const { count } = await this.prisma.interactionNote.deleteMany({
        where: { id: existing.id, version: existing.version },
      });
      if (count === 0) throw this.conflict(await this.prisma.interactionNote.findUnique({ where }));
      return null;
    }

    const author = await this.author(actor);
    const { count } = await this.prisma.interactionNote.updateMany({
      where: { id: existing.id, version: existing.version },
      data: { content, sourceHash: hash, updatedAt: new Date(), version: { increment: 1 }, ...author },
    });
    if (count === 0) throw this.conflict(await this.prisma.interactionNote.findUnique({ where }));
    const saved = await this.prisma.interactionNote.findUniqueOrThrow({ where });
    return toView(saved, hash);
  }

  /**
   * Ghi chú mất liên kết: dòng nguồn không còn (CSV mới bỏ dòng, đổi tên bệnh/thức ăn, đổi mã). Ghi chú không bị xoá khi nạp
   * lại nên nằm lại ở đây để quản trị xem và xoá. Số ghi chú nhỏ nên đọc hết, kiểm tồn tại theo lô rồi phân trang.
   */
  async listOrphanNotes(query: InteractionCatalogQuery) {
    const notes = await this.prisma.interactionNote.findMany({ orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }] });
    const alive = await this.aliveKeys(notes);
    const orphans = notes.filter((n) => !alive.has(`${n.kind}\u0000${n.refKey}`));
    const start = (query.page - 1) * query.limit;
    return {
      hits: orphans.slice(start, start + query.limit).map((n) => ({
        id: n.id,
        kind: n.kind,
        refKey: n.refKey,
        content: n.content,
        version: n.version,
        updatedByName: n.updatedByName,
        updatedAt: n.updatedAt,
      })),
      total: orphans.length,
      page: query.page,
      totalPages: Math.ceil(orphans.length / query.limit),
      limit: query.limit,
    };
  }

  /** Xoá một ghi chú mất liên kết (khoá lạc quan theo `version`). Ghi chú còn dòng nguồn thì không xoá ở đây. */
  async deleteOrphanNote(id: string, expectedVersion: number): Promise<void> {
    const note = await this.prisma.interactionNote.findUnique({ where: { id } });
    if (!note) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Ghi chú không tồn tại' });
    if (note.version !== expectedVersion) throw this.conflict(note);
    if ((await this.currentHash(note.kind as NoteKind, note.refKey)) !== null) {
      throw new ErrorException({
        code: ErrorCode.HTTP_BAD_REQUEST,
        message: 'Dòng nguồn của ghi chú này vẫn còn, hãy xoá ghi chú ngay trên danh mục',
      });
    }
    const { count } = await this.prisma.interactionNote.deleteMany({ where: { id, version: expectedVersion } });
    if (count === 0) throw this.conflict(await this.prisma.interactionNote.findUnique({ where: { id } }));
  }

  /** Tập `kind\0refKey` của các ghi chú còn dòng nguồn. Mỗi loại một truy vấn theo lô, không N+1. */
  private async aliveKeys(notes: { kind: string; refKey: string }[]): Promise<Set<string>> {
    const of = (kind: NoteKind) => notes.filter((n) => n.kind === kind).map((n) => n.refKey);
    const out = new Set<string>();
    const add = (kind: NoteKind, keys: Iterable<string>) => {
      for (const k of keys) out.add(`${kind}\u0000${k}`);
    };

    const drugs = of('DRUG');
    add(
      'DRUG',
      [...(await this.repo.existingDrugIds(drugs))].filter((k) => drugKey(k) === k),
    );

    const pairKeys = of('PAIR');
    const pairs = pairKeys.flatMap((k) => {
      const ids = parsePairKey(k);
      return ids && pairKey(ids[0], ids[1]) === k ? [ids] : [];
    });
    add('PAIR', await this.repo.existingPairKeys(pairs));

    const mappings = of('MAPPING').filter((k) => mappingKey(k) === k);
    add('MAPPING', await this.repo.existingMappingKeys(mappings));

    for (const [kind, table] of [
      ['DISEASE', 'drug_disease_interactions'],
      ['FOOD', 'drug_food_interactions'],
    ] as const) {
      const drugIds = [...new Set(of(kind).flatMap((k) => parseItemKey(k)?.drugId ?? []))];
      add(kind, await this.repo.existingItemKeys(table, drugIds));
    }
    return out;
  }

  private paging(query: InteractionCatalogQuery, levels?: readonly string[]) {
    const level = query.level?.trim();
    // Không có tập mức độ (danh sách hoạt chất) hoặc giá trị lạ thì bỏ qua bộ lọc thay vì trả rỗng ngầm.
    return {
      page: query.page,
      limit: query.limit,
      search: query.search?.trim() || undefined,
      level: level && levels?.includes(level) ? level : undefined,
    };
  }

  private async page<T>(
    kind: NoteKind,
    query: InteractionCatalogQuery,
    total: number,
    keyed: KeyedRow<T>[],
  ): Promise<CatalogPage<T>> {
    const notes = keyed.length
      ? await this.prisma.interactionNote.findMany({ where: { kind, refKey: { in: keyed.map((k) => k.key) } } })
      : [];
    const byKey = new Map(notes.map((n) => [n.refKey, n]));
    return {
      hits: keyed.map(({ row, key, hash }) => {
        const note = byKey.get(key);
        return { ...row, noteKey: key, note: note ? toView(note, hash) : null };
      }),
      total,
      page: query.page,
      totalPages: Math.ceil(total / query.limit),
      limit: query.limit,
    };
  }

  /** Băm nội dung hiện tại của dòng mà khoá trỏ tới; null = khoá sai dạng hoặc dòng không còn. */
  private async currentHash(kind: NoteKind, refKey: string): Promise<string | null> {
    if (kind === 'DRUG') {
      if (drugKey(refKey) !== refKey) return null;
      const row = await this.repo.findDrug(refKey);
      return row ? hashes.drug(row) : null;
    }
    if (kind === 'PAIR') {
      const ids = parsePairKey(refKey);
      // Khoá phải đúng dạng đã sắp: khoá lệch chiều vẫn tìm ra dòng nhưng danh sách không bao giờ hiện ghi chú đó.
      if (!ids || pairKey(ids[0], ids[1]) !== refKey) return null;
      const row = await this.repo.findPair(ids[0], ids[1]);
      return row ? hashes.pair(row) : null;
    }
    if (kind === 'MAPPING') {
      if (refKey === '' || mappingKey(refKey) !== refKey) return null;
      const row = await this.repo.findMapping(refKey);
      return row ? hashes.mapping(row) : null;
    }
    const parsed = parseItemKey(refKey);
    if (!parsed) return null;
    const table = kind === 'DISEASE' ? 'drug_disease_interactions' : 'drug_food_interactions';
    if (itemKey(parsed.drugId, parsed.name, parsed.n) !== refKey) return null;
    const source = await this.repo.findItemSource(table, parsed.drugId, parsed.name, parsed.n);
    return source ? sourceHash(source.severity, ...source.texts) : null;
  }

  private async author(actor: RequestActor): Promise<{ updatedById: string; updatedByName: string }> {
    const user = await this.prisma.user.findUnique({ where: { id: actor.user.userId }, select: { fullName: true } });
    return { updatedById: actor.user.userId, updatedByName: user?.fullName ?? actor.user.email ?? 'Quản trị' };
  }

  private conflict(current: { version: number; updatedByName: string } | null): ErrorException {
    return new ErrorException({
      code: ErrorCode.INTERACTION_NOTE_CONFLICT,
      message: current
        ? `Ghi chú vừa được ${current.updatedByName} sửa, hãy tải lại để xem bản mới nhất`
        : 'Ghi chú vừa bị xoá hoặc thay đổi, hãy tải lại',
      details: { currentVersion: current?.version ?? 0, updatedByName: current?.updatedByName ?? null },
    });
  }
}

function toView(
  n: {
    content: string;
    version: number;
    updatedById: string;
    updatedByName: string;
    updatedAt: Date;
    sourceHash: string;
  },
  currentHash: string,
): NoteView {
  return {
    content: n.content,
    version: n.version,
    updatedById: n.updatedById,
    updatedByName: n.updatedByName,
    updatedAt: n.updatedAt,
    stale: n.sourceHash !== currentHash,
  };
}
