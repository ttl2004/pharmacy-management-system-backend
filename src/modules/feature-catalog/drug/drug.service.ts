import { Injectable } from '@nestjs/common';
import { Drug, Prisma } from '@prisma/client';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { AbstractBaseService } from 'src/providers/abstract-base/abstract-base.service';
import { BaseWhere } from 'src/providers/abstract-base/repositories/abstract-base.repository';
import { DrugQuery } from './dtos/drug.query';
import {
  toLeafletLevel,
  toLeafletView,
  toPackagingSpec,
  toUnitViews,
  type DrugLeafletView,
  type DrugUnitView,
} from './drug-leaflet-view';
import { DrugRepository, type LeafletPageFilter } from './repositories/drug.repository';

/**
 * Hàng hoá đang dùng thuốc này — ADMIN thấy ngay thuốc đã có những quy cách nào trước khi tạo thêm (đi cùng câu truy vấn
 * danh sách, không thêm API). `_count.packagings` = 0 là thuốc CSDL chưa có quy cách đóng gói (hàng vẫn lưu được nhưng dòng
 * không gửi CSDL Dược được) — form hàng hoá dùng để cảnh báo.
 */
const LINKED_PRODUCTS = {
  products: {
    where: { isDeleted: false },
    orderBy: { code: 'asc' },
    select: { id: true, code: true, name: true, packagingSpec: true, status: true },
  },
  _count: { select: { packagings: true } },
} satisfies Prisma.DrugInclude;

/** Thêm `id` làm tiêu chí phụ cố định (trừ khi client đã sắp theo id) để lật trang/xuất file không trùng hay sót khi trùng giá trị sắp. */
function withIdTieBreak(sort: string): string {
  const hasId = sort.split(',').some((clause) => clause.trim().split(/[:\s]+/)[0] === 'id');
  return hasId ? sort : `${sort},id:asc`;
}

const SEARCH_FIELDS = ['code', 'name', 'ingredients', 'registrationNumber'] as const;

/** Thuốc MANUAL: form thủ công ghi cột `packagingSpec`, HDSD không có thì dùng cột; thuốc DQG chỉ lấy từ HDSD. */
function manualPackagingSpec(drug: Pick<Drug, 'source' | 'packagingSpec'>): string | null {
  if (drug.source !== 'MANUAL') return null;
  return drug.packagingSpec?.trim() || null;
}

@Injectable()
export class DrugService extends AbstractBaseService<Drug> {
  constructor(private readonly drugRepository: DrugRepository) {
    super(drugRepository);
  }

  /**
   * Gửi `leafletPriority`/`leafletLevels` → id của trang tính bằng SQL (sắp/lọc theo cấp độ HDSD); không gửi → đường
   * Prisma cũ. Cả hai đường đều chỉ truy vấn đơn vị/HDSD cho các drugId của trang.
   */
  async list(query: DrugQuery) {
    const filter: LeafletPageFilter & BaseWhere<Drug> = {};
    if (query.status) filter.status = query.status;
    if (query.isPrescription !== undefined) filter.isPrescription = query.isPrescription;
    if (query.source) filter.source = query.source;
    const sort = query.sort ?? 'name:asc';

    let page: { hits: Drug[]; total: number; page: number; totalPages: number; limit: number };
    if (query.leafletPriority || query.leafletLevels?.length) {
      const { ids, total } = await this.drugRepository.findLeafletPageIds({
        filter,
        search: query.search,
        searchFields: SEARCH_FIELDS,
        sort,
        page: query.page,
        limit: query.limit,
        priority: query.leafletPriority === true,
        levels: query.leafletLevels,
      });
      const hits = await this.drugRepository.findManyByIds(ids, LINKED_PRODUCTS);
      page = { hits, total, page: query.page, totalPages: Math.ceil(total / query.limit), limit: query.limit };
    } else {
      page = await this.drugRepository.findManyWithPagination(filter, {
        page: query.page,
        limit: query.limit,
        sort: withIdTieBreak(sort),
        search: query.search,
        searchFields: [...SEARCH_FIELDS],
        relations: LINKED_PRODUCTS,
      });
    }

    const extras = await this.loadExtras(page.hits.map((hit) => hit.id));
    return {
      ...page,
      hits: page.hits.map((hit) => {
        const extra = extras(hit.id);
        return {
          ...hit,
          leafletLevel: toLeafletLevel(hit.leafletLevel),
          units: extra.units,
          leafletPackagingSpec: extra.packagingSpec ?? manualPackagingSpec(hit),
        };
      }),
    };
  }

  async getDetail(id: string) {
    const drug = await this.drugRepository.findOne({ id }, { relations: LINKED_PRODUCTS });
    if (!drug) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Thuốc không tồn tại' });
    const extra = (await this.loadExtras([id]))(id);
    const manualSpec = manualPackagingSpec(drug);
    const leaflet =
      extra.leaflet && manualSpec && !extra.leaflet.fields.packagingSpec
        ? { ...extra.leaflet, fields: { ...extra.leaflet.fields, packagingSpec: manualSpec } }
        : extra.leaflet;
    return { ...drug, units: extra.units, leafletLevel: toLeafletLevel(drug.leafletLevel), leaflet };
  }

  /** Đơn vị + HDSD cho đúng các drugId đã cho (2-3 câu truy vấn gộp, không phụ thuộc số thuốc trong DB). */
  private async loadExtras(drugIds: string[]) {
    const [packagings, latest] = await Promise.all([
      this.drugRepository.findPackagings(drugIds),
      this.drugRepository.findLatestExtracted(drugIds),
    ]);
    const latestByDrug = new Map(latest.map((row) => [row.drugId, row]));
    return (
      id: string,
    ): {
      units: DrugUnitView[];
      leaflet: DrugLeafletView | null;
      packagingSpec: string | null;
    } => {
      const row = latestByDrug.get(id);
      return {
        units: toUnitViews(packagings.filter((item) => item.drugId === id)),
        leaflet: toLeafletView(row),
        packagingSpec: toPackagingSpec(row),
      };
    };
  }
}
