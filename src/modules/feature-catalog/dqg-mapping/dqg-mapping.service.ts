import { Injectable } from '@nestjs/common';
import { DrugSource, Prisma, ProductType, RecordStatus } from '@prisma/client';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { foldVn } from 'src/common/utils/vn-fold.util';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import type { AuditEntry } from 'src/providers/audit-log/audit-log.types';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { CatalogTransactions, productWriteLocks } from '../catalog-transactions';
import { DrugSyncRunService } from '../drug/drug-sync-run.service';
import { normalizeRegistration } from '../drug-leaflet/registration-duplicate.checker';
import { assertBaseUnitCode } from '../product/dqg-base-unit.rule';
import { PRODUCT_AUDIT_ENTITY, productUpdatedEntries } from '../product/product-audit';
import { packKey } from '../product/product.service';
import { ProductRepository } from '../product/repositories/product.repository';
import { DqgMappingsQuery, SaveMappingRequest } from './dtos/dqg-mapping.dto';
import { baseUnitNationalCode, dqgMappingProblem, type DqgMappingProblem } from './dqg-mapping.rule';

const NATIONAL_DRUG_LIMIT = 50;
const SUGGESTION_CANDIDATE_LIMIT = 200;
const SUGGESTION_LIMIT = 5;
const SUGGESTION_MIN_SCORE = 0.5;
const DEFAULT_PAGE_SIZE = 50;

const MAPPING_PRODUCT_SELECT = {
  id: true,
  code: true,
  name: true,
  baseUnitId: true,
  drug: {
    select: {
      id: true,
      code: true,
      source: true,
      ingredients: true,
      strength: true,
      registrationNumber: true,
    },
  },
  units: {
    where: { isDeleted: false },
    orderBy: [{ isBaseUnit: 'desc' }, { conversionRate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: {
      unitId: true,
      conversionRate: true,
      isBaseUnit: true,
      nationalUnitCode: true,
      unit: { select: { name: true, nationalUnitCode: true } },
    },
  },
} satisfies Prisma.ProductSelect;

type MappingProduct = Prisma.ProductGetPayload<{ select: typeof MAPPING_PRODUCT_SELECT }>;

/** Dòng ghép mã theo hợp đồng FE `dqgMappingRow` (`drugId` = id hàng hoá). */
export interface DqgMappingRow {
  drugId: string;
  drugCode: string;
  drugName: string;
  genericName: string | null;
  strength: string | null;
  registrationNumber: string | null;
  nationalDrugId: string | null;
  units: { unitId: string; unitName: string; factor: number; nationalUnitId: string | null; inherited: boolean }[];
  isFullyMapped: boolean;
  /** Lý do chưa ghép đủ (null khi đã ghép đủ) — FE dùng để giải thích; `NO_PACKAGING` = CSDL Dược chưa có quy cách đóng gói của thuốc (không ghép mã được, chờ đồng bộ danh mục). */
  mappingProblem: DqgMappingProblem | null;
}

export interface DqgMappingSuggestion {
  nationalDrugId: string;
  nationalName: string;
  nationalRegistrationNumber: string | null;
  nationalManufacturer: string | null;
  score: number;
  matchedOn: string;
}

/** Ghép hàng hoá loại thuốc với thuốc DQG và đơn vị cơ bản với mã đơn vị CSDL Dược. */
@Injectable()
export class DqgMappingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly transactions: CatalogTransactions,
    private readonly products: ProductRepository,
    private readonly audit: AuditLogService,
    private readonly syncRuns: DrugSyncRunService,
  ) {}

  /** Không có `page` → trả mảng đầy đủ (FE tự lọc/hiển thị); có `page` → dạng phân trang chuẩn. */
  async list(query: DqgMappingsQuery) {
    const q = query.q?.trim();
    const where: Prisma.ProductWhereInput = {
      type: ProductType.DRUG,
      isDeleted: false,
      ...(q && {
        OR: [
          { code: { contains: q, mode: 'insensitive' } },
          { name: { contains: q, mode: 'insensitive' } },
          { drug: { is: { ingredients: { contains: q, mode: 'insensitive' } } } },
          { drug: { is: { registrationNumber: { contains: q, mode: 'insensitive' } } } },
        ],
      }),
    };
    const products = await this.prisma.product.findMany({
      where,
      orderBy: { code: 'asc' },
      select: MAPPING_PRODUCT_SELECT,
    });
    let rows = await this.toRows(this.prisma, products);
    // "Chưa ghép" = cần người dùng ghép mã: thuốc CSDL chưa có quy cách (NO_PACKAGING) không tính, vẫn xem được ở danh sách đầy đủ.
    if (query.onlyUnmapped) rows = rows.filter((row) => !row.isFullyMapped && row.mappingProblem !== 'NO_PACKAGING');
    if (query.page === undefined) return rows;

    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    return {
      hits: rows.slice((query.page - 1) * limit, query.page * limit),
      total: rows.length,
      page: query.page,
      totalPages: Math.ceil(rows.length / limit),
      limit,
    };
  }

  /** Gợi ý theo số đăng ký chuẩn hoá (điểm cao nhất), sau đó theo tên + hàm lượng. Không dùng AI. */
  async suggestions(productId: string): Promise<DqgMappingSuggestion[]> {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, type: ProductType.DRUG, isDeleted: false },
      select: {
        name: true,
        drug: { select: { name: true, strength: true, registrationNumber: true, oldRegistrationNumber: true } },
      },
    });
    if (!product) throw this.notFound();

    const result = new Map<string, DqgMappingSuggestion>();
    const add = (row: NationalDrugBrief, score: number, matchedOn: string) => {
      const previous = result.get(row.code);
      if (previous && previous.score >= score) return;
      result.set(row.code, {
        nationalDrugId: row.code,
        nationalName: row.name,
        nationalRegistrationNumber: row.registrationNumber,
        nationalManufacturer: row.manufacturerName,
        score,
        matchedOn,
      });
    };

    const registrations = [product.drug?.registrationNumber, product.drug?.oldRegistrationNumber]
      .filter((value): value is string => !!value?.trim())
      .map(normalizeRegistration);
    for (const registration of new Set(registrations)) {
      const found = await this.prisma.$queryRaw<NationalDrugBrief[]>`
        SELECT "code", "name", "registrationNumber", "manufacturerName",
          (upper(regexp_replace(coalesce("registrationNumber", ''), '\\s', '', 'g')) = ${registration}) AS "exact"
        FROM "drugs"
        WHERE "isDeleted" = false AND "source" = 'DQG' AND "status" = 'ACTIVE'
          AND (upper(regexp_replace(coalesce("registrationNumber", ''), '\\s', '', 'g')) = ${registration}
            OR upper(regexp_replace(coalesce("oldRegistrationNumber", ''), '\\s', '', 'g')) = ${registration})
        LIMIT ${SUGGESTION_LIMIT}`;
      for (const row of found) add(row, row.exact === false ? 0.95 : 1, row.exact === false ? 'Số đăng ký cũ' : 'Số đăng ký');
    }

    const names = [product.name, product.drug?.name].filter((value): value is string => !!value);
    const strengths = [product.drug?.strength, ...names.map(extractStrength)].filter((value): value is string => !!value);
    const wantedStrengths = new Set(strengths.map(compactText));
    const firstWord = foldVn(product.name).split(' ')[0];
    if (firstWord && firstWord.length >= 3) {
      const candidates = await this.prisma.$queryRaw<NationalDrugBrief[]>`
        SELECT "code", "name", "strength", "registrationNumber", "manufacturerName"
        FROM "drugs"
        WHERE "isDeleted" = false AND "source" = 'DQG' AND "status" = 'ACTIVE'
          AND vn_fold("name") LIKE ${`${escapeLike(firstWord)}%`}
        ORDER BY "name" LIMIT ${SUGGESTION_CANDIDATE_LIMIT}`;
      for (const row of candidates) {
        const nameScore = Math.max(...names.map((name) => tokenSimilarity(name, row.name)));
        if (nameScore < 0.5) continue;
        const strengthMatch = !!row.strength && wantedStrengths.has(compactText(row.strength));
        const score = Math.min(0.9, nameScore * (strengthMatch ? 0.9 : 0.6));
        add(row, Math.round(score * 100) / 100, strengthMatch ? 'Tên và hàm lượng' : 'Tên');
      }
    }

    return [...result.values()]
      .filter((item) => item.score >= SUGGESTION_MIN_SCORE)
      .sort((a, b) => b.score - a.score)
      .slice(0, SUGGESTION_LIMIT);
  }

  /** Tra danh mục thuốc DQG đang hoạt động để người dùng tìm tay. */
  async nationalDrugs(q?: string) {
    const term = q?.trim();
    const rows = await this.prisma.drug.findMany({
      where: {
        source: DrugSource.DQG,
        status: RecordStatus.ACTIVE,
        isDeleted: false,
        ...(term && {
          OR: [
            { name: { contains: term, mode: 'insensitive' } },
            { registrationNumber: { contains: term, mode: 'insensitive' } },
            { ingredients: { contains: term, mode: 'insensitive' } },
            { code: { contains: term, mode: 'insensitive' } },
          ],
        }),
      },
      orderBy: { name: 'asc' },
      take: NATIONAL_DRUG_LIMIT,
      select: {
        code: true,
        name: true,
        registrationNumber: true,
        ingredients: true,
        strength: true,
        manufacturerName: true,
        packagingSpec: true,
        countryOfOrigin: true,
        packagings: {
          orderBy: { position: 'asc' },
          take: 1,
          select: { nationalUnit: { select: { name: true } } },
        },
      },
    });
    return rows.map((row) => ({
      nationalDrugId: row.code,
      name: row.name,
      registrationNumber: row.registrationNumber,
      activeIngredient: row.ingredients,
      strength: row.strength,
      manufacturerName: row.manufacturerName,
      packaging: row.packagingSpec,
      unitName: row.packagings[0]?.nationalUnit.name ?? null,
      countryOfOrigin: row.countryOfOrigin,
    }));
  }

  async nationalUnits() {
    const rows = await this.prisma.nationalUnit.findMany({
      where: { isActive: true },
      orderBy: { code: 'asc' },
      select: { code: true, name: true },
    });
    return rows.map((row) => ({ nationalUnitId: row.code, name: row.name }));
  }

  /**
   * Đổi `products.drugId` sang thuốc DQG và đặt mã đơn vị của các dòng đơn vị bán. Kiểm hết rồi mới ghi; R08 cho đơn vị
   * cơ bản; cờ kê đơn / kiểm soát theo thuốc như luật của hàng hoá gắn thuốc.
   */
  async save(dto: SaveMappingRequest, actor: RequestActor): Promise<DqgMappingRow> {
    const callerId = actor.user.userId;
    return this.transactions.write(productWriteLocks(dto.drugId, []), async (tx) => {
      const product = await tx.product.findFirst({
        where: { id: dto.drugId, type: ProductType.DRUG, isDeleted: false },
        select: {
          ...MAPPING_PRODUCT_SELECT,
          drugId: true,
          requiresPrescription: true,
          isControlled: true,
          indications: true,
          dosageNote: true,
          storageNote: true,
        },
      });
      if (!product) throw this.notFound();

      const drug = await tx.drug.findFirst({
        where: { code: dto.nationalDrugId, source: DrugSource.DQG, isDeleted: false, status: RecordStatus.ACTIVE },
        select: {
          id: true,
          isPrescription: true,
          specialControlType: true,
          indications: true,
          dosage: true,
          storage: true,
        },
      });
      if (!drug) throw this.invalidReference('Mã thuốc quốc gia không có trong danh mục hoặc thuốc đã ngừng lưu hành');
      await lockAdvisoryKeys(tx, [`drug:${drug.id}`]);

      const unitRows = new Map(product.units.map((row) => [row.unitId, row]));
      const wanted = new Map<string, string>();
      for (const item of dto.units) {
        if (!unitRows.has(item.unitId)) throw this.invalidReference('Có đơn vị không thuộc hàng hoá này');
        // Sheet gửi lại toàn bộ: mã trùng mã kế thừa (product_units còn null) coi như không đổi — không kiểm, không chép cứng.
        const row = unitRows.get(item.unitId)!;
        if (row.nationalUnitCode === null && row.unit.nationalUnitCode === item.nationalUnitId) continue;
        wanted.set(item.unitId, item.nationalUnitId);
      }
      const activeCodes = new Set(
        (
          await tx.nationalUnit.findMany({
            where: { code: { in: [...new Set(wanted.values())] }, isActive: true },
            select: { code: true },
          })
        ).map((row) => row.code),
      );
      for (const code of wanted.values()) {
        if (!activeCodes.has(code)) throw this.invalidReference(`Mã đơn vị quốc gia ${code} không có trong danh mục`);
      }

      // R08 trên mã sau khi ghép.
      const base = unitRows.get(product.baseUnitId);
      await assertBaseUnitCode(
        tx,
        drug.id,
        base?.unit.name ?? '',
        wanted.get(product.baseUnitId) ?? base?.nationalUnitCode ?? base?.unit.nationalUnitCode,
      );

      // Chống trùng quy cách như tạo/sửa hàng: một thuốc không có hai hàng cùng bộ đơn vị.
      const twin = (await this.products.findPacksByDrug(tx, drug.id, product.id)).find(
        (pack) => packKey(pack.units) === packKey(product.units),
      );
      if (twin) {
        throw new ErrorException({
          code: ErrorCode.DUPLICATE_CODE,
          message: `Thuốc này đã có sản phẩm ${twin.code} cùng quy cách đơn vị`,
        });
      }

      const data: Prisma.ProductUncheckedUpdateInput = {
        drugId: drug.id,
        requiresPrescription: drug.isPrescription,
        updatedBy: callerId,
      };
      if (drug.specialControlType > 0) data.isControlled = true;
      if (!product.drugId) {
        if (product.indications === null) data.indications = drug.indications;
        if (product.dosageNote === null) data.dosageNote = drug.dosage;
        if (product.storageNote === null) data.storageNote = drug.storage;
      }
      await this.products.updateProduct(tx, product.id, data);

      const codesBefore: Record<string, string | null> = {};
      const codesAfter: Record<string, string | null> = {};
      for (const [unitId, code] of wanted) {
        const row = unitRows.get(unitId);
        if (!row || row.nationalUnitCode === code) continue;
        codesBefore[unitId] = row.nationalUnitCode;
        codesAfter[unitId] = code;
        await tx.productUnit.updateMany({
          where: { productId: product.id, unitId, isDeleted: false },
          data: { nationalUnitCode: code, updatedBy: callerId },
        });
      }

      const updated = await tx.product.findFirstOrThrow({ where: { id: product.id }, select: MAPPING_PRODUCT_SELECT });
      const label = { code: product.code, name: product.name };
      const entries: AuditEntry[] = productUpdatedEntries(
        product.id,
        { ...label, drugId: product.drugId, requiresPrescription: product.requiresPrescription, isControlled: product.isControlled },
        {
          ...label,
          drugId: drug.id,
          requiresPrescription: drug.isPrescription,
          isControlled: drug.specialControlType > 0 ? true : product.isControlled,
        },
      );
      if (Object.keys(codesAfter).length) {
        entries.push({
          event: 'PRODUCT.UPDATED',
          entityType: PRODUCT_AUDIT_ENTITY,
          entityId: product.id,
          entityLabel: product.code,
          branchIds: [],
          searchTerms: [product.code, product.name],
          before: { nationalUnitCodes: codesBefore },
          after: { nationalUnitCodes: codesAfter },
        });
      }
      if (entries.length) await this.audit.record(tx, auditActorOf(actor), entries);

      return (await this.toRows(tx, [updated]))[0];
    });
  }

  /**
   * Tạo run đồng bộ nền (INCREMENTAL, gồm cả danh mục phụ — worker đồng bộ danh mục phụ trước) và trả `runId`;
   * theo dõi ở màn Đồng bộ CSDL Dược. Đang có run chạy → lỗi 1608.
   */
  async syncMasterData(actor: RequestActor) {
    return this.syncRuns.create({ kind: 'INCREMENTAL' }, actor.user.userId);
  }

  /** Dùng chung cho `list` / `save`: gom packagings và mã đơn vị hợp lệ một lần cho cả lô hàng. */
  private async toRows(client: Prisma.TransactionClient | PrismaService, products: MappingProduct[]): Promise<DqgMappingRow[]> {
    const drugIds = [...new Set(products.flatMap((p) => (p.drug?.source === DrugSource.DQG ? [p.drug.id] : [])))];
    const packagings = drugIds.length
      ? await client.drugPackaging.findMany({ where: { drugId: { in: drugIds } }, select: { drugId: true, nationalUnitCode: true } })
      : [];
    const packagingByDrug = new Map<string, string[]>();
    for (const row of packagings) {
      packagingByDrug.set(row.drugId, [...(packagingByDrug.get(row.drugId) ?? []), row.nationalUnitCode]);
    }

    return products.map((product) => {
      const dqg = product.drug?.source === DrugSource.DQG ? product.drug : null;
      // Cùng định nghĩa với số đếm ở màn kết nối và với bước dựng payload (dqg-mapping.rule.ts).
      const mappingProblem = dqgMappingProblem({
        source: product.drug?.source,
        baseUnitCode: baseUnitNationalCode(product.units),
        packagingCodes: dqg ? (packagingByDrug.get(dqg.id) ?? []) : [],
      });
      return {
        drugId: product.id,
        drugCode: product.code,
        drugName: product.name,
        genericName: product.drug?.ingredients ?? null,
        strength: product.drug?.strength ?? null,
        registrationNumber: product.drug?.registrationNumber ?? null,
        nationalDrugId: dqg?.code ?? null,
        units: product.units.map((row) => ({
          unitId: row.unitId,
          unitName: row.unit.name,
          factor: row.conversionRate,
          // Mã ở product_units, thiếu thì mã của đơn vị tính — giống cách builder gửi.
          nationalUnitId: row.nationalUnitCode ?? row.unit.nationalUnitCode,
          // true = chưa có mã riêng ở product_units, đang hiện mã kế thừa từ đơn vị tính.
          inherited: row.nationalUnitCode === null && row.unit.nationalUnitCode !== null,
        })),
        isFullyMapped: mappingProblem === null,
        mappingProblem,
      };
    });
  }

  private notFound(): ErrorException {
    return new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Hàng hoá không tồn tại' });
  }

  private invalidReference(message: string): ErrorException {
    return new ErrorException({ code: ErrorCode.INVALID_REFERENCE, message });
  }
}

interface NationalDrugBrief {
  code: string;
  name: string;
  strength?: string | null;
  registrationNumber: string | null;
  manufacturerName: string | null;
  exact?: boolean;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

/** So hàm lượng: bỏ khoảng trắng, chữ thường (`500 mg` = `500mg`). */
function compactText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '');
}

/** Tách hàm lượng dạng `500mg`, `5 ml`, `0,5%` từ tên hàng. */
function extractStrength(name: string): string | null {
  const match = /(\d+(?:[.,]\d+)?)\s*(mg|mcg|µg|g|ml|iu|ui|%)/i.exec(name);
  return match ? match[0] : null;
}

/** Độ giống tên theo tập từ chuẩn hoá bỏ dấu (Dice), 0..1. */
function tokenSimilarity(a: string, b: string): number {
  const left = new Set(foldVn(a).split(' ').filter(Boolean));
  const right = new Set(foldVn(b).split(' ').filter(Boolean));
  if (!left.size || !right.size) return 0;
  let common = 0;
  for (const token of left) if (right.has(token)) common++;
  return (2 * common) / (left.size + right.size);
}
