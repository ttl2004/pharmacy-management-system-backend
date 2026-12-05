import { Injectable, Logger } from '@nestjs/common';
import { DrugSyncItemAction, DrugSyncUnitMapping, NationalCatalogKind, Prisma } from '@prisma/client';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { foldVn } from 'src/common/utils/vn-fold.util';
import { CsdlDuocCatalogClient, type CsdlDuocCatalogKind } from 'src/providers/csdl-duoc/csdl-duoc-catalog.client';
import { DqgAccountService } from 'src/providers/csdl-duoc/dqg-account.service';

export interface CatalogSyncCount {
  /** Số dòng nguồn trả về (đã upsert). */
  total: number;
  /** Số dòng không còn trong nguồn nên bị đánh dấu `isActive = false`. */
  deactivated: number;
}

export interface UnitSeedCount {
  /** Số đơn vị nội bộ mới tạo từ đơn vị quốc gia. */
  created: number;
  /** Số đơn vị nội bộ sẵn có (trùng tên) được ghép mã. */
  linked: number;
  /** Mã đơn vị quốc gia được ghép vào đơn vị nội bộ sẵn có. */
  linkedCodes: string[];
  /** Mã đơn vị quốc gia được tạo đơn vị nội bộ mới. */
  createdCodes: string[];
}

/** Số liệu đợt đơn vị tính: so với `national_units` trước khi upsert. */
export interface UnitSyncStats {
  total: number;
  inserted: number;
  updated: number;
  unchanged: number;
  deactivated: number;
}

export interface UnitSyncItem {
  code: string;
  action: DrugSyncItemAction;
  /** Điền sau khi nạp đơn vị nội bộ (`seedUnits`). */
  unitMapping?: DrugSyncUnitMapping;
}

/** Kết quả `syncAll`: danh mục phụ + số liệu / danh sách đơn vị + số đơn vị nội bộ tự ghép / tự tạo. */
export interface NationalSyncOutcome {
  catalogs: NationalCatalogSyncResult;
  units: UnitSyncStats;
  unitItems: UnitSyncItem[];
  seeded: UnitSeedCount;
}

/** Kết quả theo từng danh mục (`units`, `drug-groups`, `countries`, `routes`). */
export type NationalCatalogSyncResult = Record<CsdlDuocCatalogKind, CatalogSyncCount>;

/** Bảng tra tên + mã đơn vị hợp lệ cho đồng bộ thuốc (B4). */
export interface NationalLookups {
  drugGroups: Map<string, string>;
  countries: Map<string, string>;
  routes: Map<string, string>;
  /** Mã đơn vị tính quốc gia đang hợp lệ (`national_units.isActive`). */
  unitCodes: ReadonlySet<string>;
}

const CODE_MAX = 20;
const UNIT_NAME_MAX = 200;
const CATALOG_NAME_MAX = 250;
/** Cột `units.name` chỉ 50 ký tự. */
const INTERNAL_UNIT_NAME_MAX = 50;

const CATALOGS = [
  { api: 'drug-groups', kind: NationalCatalogKind.DRUG_GROUP },
  { api: 'countries', kind: NationalCatalogKind.COUNTRY },
  { api: 'routes', kind: NationalCatalogKind.ROUTE },
] as const;

/** Đồng bộ danh mục phụ của CSDL Dược (đơn vị, nhóm thuốc, quốc gia, đường dùng) bằng tài khoản chuỗi. */
@Injectable()
export class NationalCatalogSyncService {
  private readonly logger = new Logger(NationalCatalogSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: DqgAccountService,
    private readonly catalog: CsdlDuocCatalogClient,
  ) {}

  /**
   * Tải đủ 4 danh mục rồi upsert, sau đó nạp đơn vị quốc gia thành `units`. Dòng vắng trong nguồn → `isActive = false`.
   * Việc tạo/ghép đơn vị nội bộ chạy sau cùng, cùng transaction với `record` (ghi lịch sử đợt): lỗi hay huỷ ở
   * `record` thì đơn vị nội bộ cũng không được tạo/ghép, lần sau vẫn ghép lại và ghi đủ nguồn ghép.
   */
  async syncAll(
    record?: (tx: Prisma.TransactionClient, outcome: NationalSyncOutcome) => Promise<void>,
  ): Promise<NationalSyncOutcome> {
    const accountId = await this.requireChainAccountId();
    const unitSync = await this.syncUnits(accountId);
    const [drugGroups, countries, routes] = await Promise.all(
      CATALOGS.map((c) => this.syncCatalog(accountId, c.api, c.kind)),
    );
    const { items: unitItems, ...units } = unitSync;
    const outcome: NationalSyncOutcome = {
      catalogs: {
        units: { total: units.total, deactivated: units.deactivated },
        'drug-groups': drugGroups,
        countries,
        routes,
      },
      units,
      unitItems,
      seeded: { created: 0, linked: 0, linkedCodes: [], createdCodes: [] },
    };
    outcome.seeded = await this.seedUnits(async (tx, seeded) => {
      const linkedSet = new Set(seeded.linkedCodes);
      const createdSet = new Set(seeded.createdCodes);
      for (const item of unitItems) {
        if (linkedSet.has(item.code)) item.unitMapping = 'LINKED';
        else if (createdSet.has(item.code)) item.unitMapping = 'CREATED';
      }
      outcome.seeded = seeded;
      await record?.(tx, outcome);
    });
    this.logger.log(
      `Nạp đơn vị quốc gia: tạo ${outcome.seeded.created}, ghép mã ${outcome.seeded.linked} đơn vị nội bộ`,
    );
    return outcome;
  }

  /** Map id → tên cho nhóm thuốc/quốc gia/đường dùng và tập mã đơn vị hợp lệ, đọc từ bảng đã đồng bộ. */
  async loadLookups(): Promise<NationalLookups> {
    const [catalogs, units] = await Promise.all([
      this.prisma.nationalCatalog.findMany({ select: { kind: true, code: true, name: true } }),
      this.prisma.nationalUnit.findMany({ where: { isActive: true }, select: { code: true } }),
    ]);
    const toMap = (kind: NationalCatalogKind) =>
      new Map(catalogs.filter((c) => c.kind === kind).map((c) => [c.code, c.name]));
    return {
      drugGroups: toMap(NationalCatalogKind.DRUG_GROUP),
      countries: toMap(NationalCatalogKind.COUNTRY),
      routes: toMap(NationalCatalogKind.ROUTE),
      unitCodes: new Set(units.map((u) => u.code)),
    };
  }

  private async requireChainAccountId(): Promise<string> {
    const account = await this.accounts.getChainAccount();
    if (!account) {
      throw new ErrorException({
        code: ErrorCode.DQG_ACCOUNT_NOT_CONFIGURED,
        message: 'Chưa có tài khoản chuỗi CSDL Dược - hãy kết nối chi nhánh chuỗi trước khi đồng bộ danh mục',
      });
    }
    return account.id;
  }

  /** Nguồn rỗng gần như chắc chắn là sự cố — ghi vào sẽ vô hiệu hoá cả danh mục nên huỷ. */
  private async fetchNonEmpty(accountId: string, api: CsdlDuocCatalogKind, nameMax: number) {
    const items = await this.catalog.fetchCatalog(accountId, api);
    const unique = new Map(
      items.filter((i) => i.id).map((i) => [i.id.slice(0, CODE_MAX), i.name.slice(0, nameMax)] as const),
    );
    if (!unique.size) {
      throw new ErrorException({
        code: ErrorCode.DRUG_SOURCE_UNAVAILABLE,
        message: `Nguồn CSDL Dược trả danh mục ${api} rỗng, huỷ đồng bộ`,
      });
    }
    return { codes: [...unique.keys()], names: [...unique.values()] };
  }

  private async syncUnits(accountId: string): Promise<UnitSyncStats & { items: UnitSyncItem[] }> {
    const { codes, names } = await this.fetchNonEmpty(accountId, 'units', UNIT_NAME_MAX);
    return this.prisma.$transaction(async (tx) => {
      // Đọc bản hiện có (~14 dòng) trước khi upsert để biết từng mã là mới / đổi / không đổi / vắng nguồn.
      const existing = new Map(
        (await tx.nationalUnit.findMany({ select: { code: true, name: true, isActive: true } })).map((u) => [
          u.code,
          u,
        ]),
      );
      const items: UnitSyncItem[] = [];
      const stats = { inserted: 0, updated: 0, unchanged: 0, deactivated: 0 };
      const inSource = new Set(codes);
      codes.forEach((code, i) => {
        const old = existing.get(code);
        const action: DrugSyncItemAction = !old
          ? 'INSERTED'
          : old.name !== names[i] || !old.isActive
            ? 'UPDATED'
            : 'UNCHANGED';
        items.push({ code, action });
        if (action === 'INSERTED') stats.inserted++;
        else if (action === 'UPDATED') stats.updated++;
        else stats.unchanged++;
      });
      for (const [code, old] of existing) {
        if (old.isActive && !inSource.has(code)) {
          items.push({ code, action: 'DEACTIVATED' });
          stats.deactivated++;
        }
      }
      await tx.$executeRaw`
        INSERT INTO "national_units" ("code", "name", "syncedAt", "isActive")
        SELECT c, n, now(), true FROM unnest(${codes}::text[], ${names}::text[]) AS t(c, n)
        ON CONFLICT ("code") DO UPDATE
          SET "name" = EXCLUDED."name", "syncedAt" = EXCLUDED."syncedAt", "isActive" = true`;
      await tx.$executeRaw`
        UPDATE "national_units" SET "isActive" = false WHERE "isActive" AND "code" <> ALL(${codes}::text[])`;
      return { total: codes.length, ...stats, items };
    });
  }

  private async syncCatalog(
    accountId: string,
    api: 'drug-groups' | 'countries' | 'routes',
    kind: NationalCatalogKind,
  ): Promise<CatalogSyncCount> {
    const { codes, names } = await this.fetchNonEmpty(accountId, api, CATALOG_NAME_MAX);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "national_catalogs" ("kind", "code", "name", "syncedAt", "isActive")
        SELECT ${kind}::"NationalCatalogKind", c, n, now(), true FROM unnest(${codes}::text[], ${names}::text[]) AS t(c, n)
        ON CONFLICT ("kind", "code") DO UPDATE
          SET "name" = EXCLUDED."name", "syncedAt" = EXCLUDED."syncedAt", "isActive" = true`;
      const deactivated = await tx.$executeRaw`
        UPDATE "national_catalogs" SET "isActive" = false
        WHERE "kind" = ${kind}::"NationalCatalogKind" AND "isActive" AND "code" <> ALL(${codes}::text[])`;
      return { total: codes.length, deactivated };
    });
  }

  /**
   * Nạp đơn vị quốc gia đang dùng thành `units` đã ghép mã. Mã chưa có đơn vị nội bộ nào mang: ghép vào đơn vị nội bộ
   * trùng tên (bỏ dấu) chưa có mã, không có thì tạo mới. Không bao giờ ghi đè mã đã ghép (kể cả mã vừa ghép ở vòng
   * trước của chính đợt này). `afterSeed` chạy trong cùng transaction để ghi lịch sử cùng lúc.
   */
  private async seedUnits(
    afterSeed: (tx: Prisma.TransactionClient, seeded: UnitSeedCount) => Promise<void>,
  ): Promise<UnitSeedCount> {
    return this.prisma.$transaction(async (tx) => {
      await lockAdvisoryKeys(tx, ['national-unit-seed']);
      const national = await tx.nationalUnit.findMany({
        where: { isActive: true },
        select: { code: true, name: true },
        orderBy: { code: 'asc' },
      });
      const internal = await tx.unit.findMany({
        select: { id: true, code: true, name: true, nationalUnitCode: true, isDeleted: true },
      });
      const takenCodes = new Set(internal.map((u) => u.code));
      const linkedCodes = new Set(
        internal.filter((u) => !u.isDeleted && u.nationalUnitCode).map((u) => u.nationalUnitCode as string),
      );

      const result: UnitSeedCount = { created: 0, linked: 0, linkedCodes: [], createdCodes: [] };
      for (const item of national) {
        if (linkedCodes.has(item.code)) continue;
        const folded = foldVn(item.name);
        const same = internal.filter((u) => !u.isDeleted && !u.nationalUnitCode && foldVn(u.name) === folded);
        if (same.length) {
          await tx.unit.updateMany({
            where: { id: { in: same.map((u) => u.id) } },
            data: { nationalUnitCode: item.code },
          });
          // Đánh dấu đã ghép để mã quốc gia sau (trùng tên sau bỏ dấu) không ghi đè.
          for (const u of same) u.nationalUnitCode = item.code;
          result.linked += same.length;
          result.linkedCodes.push(item.code);
          continue;
        }
        const code = uniqueUnitCode(item, takenCodes);
        takenCodes.add(code);
        await tx.unit.create({
          data: { code, name: item.name.slice(0, INTERNAL_UNIT_NAME_MAX), nationalUnitCode: item.code },
        });
        result.created++;
        result.createdCodes.push(item.code);
      }
      await afterSeed(tx, result);
      return result;
    });
  }
}

/**
 * Mã `units.code` theo quy ước bảng: chữ in hoa không dấu, số, `_`/`-`, tối đa 20 ký tự (vd `Hộp` → `HOP`).
 * Trùng mã khác thì thêm hậu tố `-<mã quốc gia>`, vẫn trùng thì thêm số thứ tự.
 */
function uniqueUnitCode(item: { code: string; name: string }, taken: ReadonlySet<string>): string {
  const base = foldVn(item.name)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, CODE_MAX);
  const safeNational = item.code.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const withSuffix = (stem: string, suffix: string) => `${stem.slice(0, CODE_MAX - suffix.length)}${suffix}`;
  let candidate = base || withSuffix('QG', `-${safeNational}`);
  if (!taken.has(candidate)) return candidate;
  candidate = withSuffix(base || 'QG', `-${safeNational}`);
  for (let n = 2; taken.has(candidate); n++) candidate = withSuffix(base || 'QG', `-${safeNational}-${n}`);
  return candidate;
}
