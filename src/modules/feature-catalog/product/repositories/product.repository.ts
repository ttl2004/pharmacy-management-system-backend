import { Injectable } from '@nestjs/common';
import { Prisma, Product, ReceiptStatus, RecordStatus, TransferStatus } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import {
  type CatalogSortKey,
  PRODUCT_FILTER_JOINS,
  type ProductListFilter,
  catalogSortExpr,
  orderBySql,
  productFilterConditions,
} from 'src/common/databases/sql/product-filter.sql';
import { type ProductListItem, findListItemsInOrder } from 'src/common/databases/product-list-item';
import { escapeLike } from 'src/common/utils/like-pattern.util';
import { BaseWhere, PaginationResult } from 'src/providers/abstract-base/repositories/abstract-base.repository';
import { PrismaBaseRepository } from 'src/providers/abstract-base/repositories/prisma-base.repository';

/**
 * Mã hàng tự sinh: `SP` + số từ SEQUENCE `product_code_seq`, đệm 4 chữ số (`SP0001`) cho khớp mã đang có; vượt 9 999
 * thì mã tự dài thêm, không vỡ. Cùng cách sinh mã chứng từ kho (`DOCUMENT_CODE_FORMATS`): không dùng `MAX + 1`.
 */
export const PRODUCT_CODE_FORMAT = { prefix: 'SP', sequence: 'product_code_seq', digits: 4 } as const;
/** Số lần bỏ qua mã đã bị nhập tay chiếm trước khi bỏ cuộc (thực tế hầu như không xảy ra). */
const MAX_CODE_ATTEMPTS = 100;

/**
 * Các cột đọc được của Product. Cố ý dùng `select` tường minh thay vì trả nguyên row: ẩn
 * `isDeleted`/`createdBy`/`updatedBy` và chỉ lấy quan hệ ở dạng tóm tắt.
 */
const PRODUCT_BASE_SELECT = {
  id: true,
  code: true,
  barcode: true,
  name: true,
  imageUrls: true,
  categoryId: true,
  manufacturerId: true,
  baseUnitId: true,
  dosageForm: true,
  packagingSpec: true,
  requiresPrescription: true,
  minStockLevel: true,
  status: true,
  type: true,
  trackBatches: true,
  isControlled: true,
  maxStockLevel: true,
  shortName: true,
  weight: true,
  weightUnit: true,
  isFavourite: true,
  routeId: true,
  drugId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ProductSelect;

const PRODUCT_SUMMARY_SELECT = {
  ...PRODUCT_BASE_SELECT,
  category: { select: { id: true, code: true, name: true } },
  manufacturer: { select: { id: true, code: true, name: true } },
  baseUnit: { select: { id: true, code: true, name: true } },
  // Hoạt chất, hàm lượng… là thông tin của thuốc, không lưu trùng trên hàng hoá.
  drug: { select: { id: true, code: true, name: true, ingredients: true, strength: true } },
} satisfies Prisma.ProductSelect;

const PRODUCT_DETAIL_SELECT = {
  ...PRODUCT_SUMMARY_SELECT,
  indications: true,
  dosageNote: true,
  storageNote: true,
  description: true,
  orderNote: true,
  route: { select: { id: true, name: true } },
  drug: {
    select: {
      id: true,
      code: true,
      name: true,
      ingredients: true,
      strength: true,
      isPrescription: true,
      specialControlType: true,
      registrationNumber: true,
      registrationExpiresAt: true,
      manufacturerName: true,
      countryOfOrigin: true,
      status: true,
      // Thuốc nhập tay (MANUAL) sửa được trong drawer sửa sản phẩm: cần nguồn, 5 trường từ tờ HDSD và ảnh HDSD.
      source: true,
      interactions: true,
      pregnancyLactation: true,
      overdose: true,
      shelfLife: true,
      dosageFormText: true,
      contraindications: true,
      sideEffects: true,
      warnings: true,
      leafletImageUrls: true,
      // Số sản phẩm chưa xoá gắn cùng thuốc; đưa ra ngoài thành `drugProductCount` ở `findDetailWith`.
      _count: { select: { products: { where: { isDeleted: false } } } },
    },
  },
  units: {
    where: { isDeleted: false },
    orderBy: [{ isBaseUnit: 'desc' }, { conversionRate: 'asc' }],
    select: {
      id: true,
      conversionRate: true,
      salePrice: true,
      barcode: true,
      isBaseUnit: true,
      allowLooseSale: true,
      nationalUnitCode: true,
      status: true,
      unit: { select: { id: true, code: true, name: true } },
    },
  },
  locations: {
    orderBy: { location: { name: 'asc' } },
    select: { location: { select: { id: true, name: true } } },
  },
} satisfies Prisma.ProductSelect;

export type ProductSummary = Prisma.ProductGetPayload<{ select: typeof PRODUCT_SUMMARY_SELECT }>;
export interface CatalogPageOptions {
  page: number;
  limit: number;
  sortBy?: CatalogSortKey;
  sortDir: 'asc' | 'desc';
  /** Chỉ lấy sản phẩm đã xoá mềm (cho người có quyền xoá, để khôi phục). */
  deleted: boolean;
}

/** Dòng ProductUnit dùng cho đối chiếu replace-all (kể cả dòng đã xoá mềm). */
export type ProductUnitRow = {
  id: string;
  unitId: string;
  isDeleted: boolean;
  conversionRate: number;
  salePrice: number;
  barcode: string | null;
  nationalUnitCode: string | null;
  unit: { name: string };
};

type ProductDetailRow = Prisma.ProductGetPayload<{ select: typeof PRODUCT_DETAIL_SELECT }>;
type ProductDetailDrug = Omit<NonNullable<ProductDetailRow['drug']>, '_count'>;
/** Chi tiết sản phẩm; `drugProductCount` = số sản phẩm chưa xoá gắn cùng thuốc (0 khi chưa gắn thuốc). */
export type ProductDetail = Omit<ProductDetailRow, 'drug'> & {
  drug: ProductDetailDrug | null;
  drugProductCount: number;
};

function toProductDetail(row: ProductDetailRow | null): ProductDetail | null {
  if (!row) return null;
  if (!row.drug) return { ...row, drug: null, drugProductCount: 0 };
  const { _count, ...drug } = row.drug;
  return { ...row, drug, drugProductCount: _count.products };
}
/** Phần thuốc trong danh mục mà hàng hoá cần khi liên kết: cờ kê đơn (chép) và văn bản điền sẵn. */
const LINKED_DRUG_SELECT = {
  id: true,
  source: true,
  isPrescription: true,
  specialControlType: true,
  indications: true,
  dosage: true,
  storage: true,
} satisfies Prisma.DrugSelect;

export type LinkedDrug = Prisma.DrugGetPayload<{ select: typeof LINKED_DRUG_SELECT }>;

/** Một hàng hoá cùng thuốc, kèm bộ đơn vị bán — để so quy cách khi chống trùng. */
export interface DrugPack {
  code: string;
  units: { unitId: string; conversionRate: number }[];
}

/**
 * Bộ trường cho storefront — tách hẳn khỏi bộ nội bộ để mỗi lần thêm cột mới phải chủ động quyết định
 * nó có ra công khai hay không, thay vì tự động lọt ra theo bộ nội bộ.
 */
const PUBLIC_PRODUCT_LIST_SELECT = {
  id: true,
  name: true,
  imageUrls: true,
  dosageForm: true,
  packagingSpec: true,
  requiresPrescription: true,
  // Thông tin dược đọc từ danh mục — chỉ hoạt chất và hàm lượng ra công khai.
  drug: { select: { ingredients: true, strength: true } },
  category: { select: { id: true, name: true } },
  manufacturer: { select: { id: true, name: true } },
  units: {
    where: { isDeleted: false, status: RecordStatus.ACTIVE },
    orderBy: [{ isBaseUnit: 'desc' }, { conversionRate: 'asc' }],
    select: { conversionRate: true, salePrice: true, unit: { select: { name: true } } },
  },
} satisfies Prisma.ProductSelect;

const PUBLIC_PRODUCT_DETAIL_SELECT = {
  ...PUBLIC_PRODUCT_LIST_SELECT,
  indications: true,
  dosageNote: true,
  storageNote: true,
} satisfies Prisma.ProductSelect;

export type PublicProductSummary = Prisma.ProductGetPayload<{ select: typeof PUBLIC_PRODUCT_LIST_SELECT }>;
export type PublicProductDetail = Prisma.ProductGetPayload<{ select: typeof PUBLIC_PRODUCT_DETAIL_SELECT }>;

export interface ProductPageOptions {
  page: number;
  limit: number;
  sort?: string;
  search?: string;
  searchFields?: string[];
  /** Chỉ lấy sản phẩm đã xoá mềm (cho người có quyền xoá, để khôi phục). */
  deleted?: boolean;
}

/** Trường tìm kiếm ảo: hoạt chất nằm ở thuốc liên kết (`drugs.ingredients`), không còn là cột của hàng hoá. */
export const DRUG_INGREDIENTS_SEARCH_FIELD = 'drug.ingredients';

@Injectable()
export class ProductRepository extends PrismaBaseRepository<Product> {
  constructor(prisma: PrismaService) {
    super(prisma, 'Product');
  }

  /** Như repository nền, cộng thêm hàng hoá có thuốc liên kết khớp hoạt chất khi được yêu cầu — cùng một câu truy vấn. */
  protected override resolveSearchWhere(search?: string, searchFields?: string[]): Record<string, unknown> | undefined {
    const conditions = this.searchConditions(search, searchFields);
    if (search && searchFields?.includes(DRUG_INGREDIENTS_SEARCH_FIELD)) {
      conditions.push({ drug: { ingredients: { contains: escapeLike(search), mode: 'insensitive' } } });
    }
    return conditions.length ? { OR: conditions } : undefined;
  }

  /**
   * Danh sách Product kèm quan hệ tóm tắt. Repository nền chỉ `include` boolean nên không lọc được
   * ProductUnit đã xoá mềm hay `select` gọn quan hệ — vì vậy đọc bằng truy vấn riêng ở đây.
   */
  async findPageWithSummary(
    filter: BaseWhere<Product>,
    options: ProductPageOptions,
  ): Promise<PaginationResult<ProductSummary>> {
    const built = this.buildWhere(filter, this.resolveSearchWhere(options.search, options.searchFields));
    // `buildWhere` luôn ép `isDeleted: false`; danh sách "đã xoá" (để khôi phục) đảo cờ ở phần gốc điều kiện.
    const where = (options.deleted ? this.onlyDeleted(built) : built) as Prisma.ProductWhereInput;

    const [hits, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        orderBy: this.toOrder(options.sort),
        take: options.limit,
        skip: (options.page - 1) * options.limit,
        select: PRODUCT_SUMMARY_SELECT,
      }),
      this.prisma.product.count({ where }),
    ]);

    return {
      hits,
      total,
      page: options.page,
      totalPages: Math.ceil(total / options.limit),
      limit: options.limit,
    };
  }

  /**
   * Danh mục hàng hoá: lọc, sắp xếp, đếm hoàn toàn ở SQL (một câu lấy id trang + một câu đếm), rồi đọc đủ trường cho
   * ≤ `limit` dòng bằng một câu Prisma. Không phụ thuộc chi nhánh.
   */
  async findCatalogPage(
    filter: ProductListFilter,
    options: CatalogPageOptions,
  ): Promise<PaginationResult<ProductListItem>> {
    const where = Prisma.join(
      [Prisma.sql`p."isDeleted" = ${options.deleted}`, ...productFilterConditions(filter, 'ALL')],
      ' AND ',
    );
    const from = Prisma.sql`FROM "products" p ${PRODUCT_FILTER_JOINS} WHERE ${where}`;
    const order = orderBySql(options.sortBy ? catalogSortExpr(options.sortBy) : null, options.sortDir);
    const [idRows, [{ count }]] = await Promise.all([
      this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT p."id" ${from} ORDER BY ${order}
        LIMIT ${options.limit} OFFSET ${(options.page - 1) * options.limit}`),
      this.prisma.$queryRaw<{ count: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS "count" ${from}`),
    ]);
    const hits = await findListItemsInOrder(
      this.prisma,
      idRows.map((r) => r.id),
    );
    return {
      hits,
      total: count,
      page: options.page,
      totalPages: Math.ceil(count / options.limit),
      limit: options.limit,
    };
  }

  private onlyDeleted(where: Record<string, unknown>): Record<string, unknown> {
    if (Array.isArray(where.AND)) {
      const [base, ...rest] = where.AND as Record<string, unknown>[];
      return { AND: [{ ...base, isDeleted: true }, ...rest] };
    }
    return { ...where, isDeleted: true };
  }

  /** Chi tiết Product kèm cấu hình đơn vị bán đang hoạt động. */
  findDetail(id: string): Promise<ProductDetail | null> {
    return this.findDetailWith(this.prisma, id);
  }

  /**
   * Bản dùng được **bên trong transaction**: đọc và ghi phải chung một client, nếu không phần suy luận
   * (`baseUnitId` hiệu lực, invariant đơn vị cơ bản) sẽ dựa trên snapshot cũ và ghi đè mất thay đổi đã
   * commit của request khác.
   */
  async findDetailWith(client: Prisma.TransactionClient, id: string): Promise<ProductDetail | null> {
    const row = await client.product.findFirst({ where: { id, isDeleted: false }, select: PRODUCT_DETAIL_SELECT });
    return toProductDetail(row);
  }

  /**
   * Danh sách đọc công khai cho storefront. Cùng khuôn với `findPageWithSummary` nhưng dùng bộ trường
   * công khai; service ép `status = ACTIVE` vì DTO công khai không nhận trạng thái từ client.
   */
  async findPublicPage(
    filter: BaseWhere<Product>,
    options: ProductPageOptions,
  ): Promise<PaginationResult<PublicProductSummary>> {
    const where = this.buildWhere(
      filter,
      this.resolveSearchWhere(options.search, options.searchFields),
    ) as Prisma.ProductWhereInput;

    const [hits, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        orderBy: this.toOrder(options.sort),
        take: options.limit,
        skip: (options.page - 1) * options.limit,
        select: PUBLIC_PRODUCT_LIST_SELECT,
      }),
      this.prisma.product.count({ where }),
    ]);

    return {
      hits,
      total,
      page: options.page,
      totalPages: Math.ceil(total / options.limit),
      limit: options.limit,
    };
  }

  /** Chi tiết công khai: sản phẩm ngừng bán hoặc đã xoá mềm trả `null` như không tồn tại. */
  findPublicDetail(id: string): Promise<PublicProductDetail | null> {
    return this.prisma.product.findFirst({
      where: { id, isDeleted: false, status: RecordStatus.ACTIVE },
      select: PUBLIC_PRODUCT_DETAIL_SELECT,
    });
  }

  /** Nhóm sản phẩm dùng được làm tham chiếu: chưa xoá mềm và đang ACTIVE. */
  findActiveCategory(client: Prisma.TransactionClient, id: string): Promise<{ id: string } | null> {
    return client.category.findFirst({
      where: { id, isDeleted: false, status: RecordStatus.ACTIVE },
      select: { id: true },
    });
  }

  /** Hãng sản xuất dùng được làm tham chiếu: chưa xoá mềm và đang ACTIVE. */
  findActiveManufacturer(client: Prisma.TransactionClient, id: string): Promise<{ id: string } | null> {
    return client.manufacturer.findFirst({
      where: { id, isDeleted: false, status: RecordStatus.ACTIVE },
      select: { id: true },
    });
  }

  /** Đơn vị chỉ cần tồn tại và chưa xoá mềm — bảng `units` không có cột trạng thái. */
  findUnits(
    client: Prisma.TransactionClient,
    ids: string[],
  ): Promise<{ id: string; name: string; nationalUnitCode: string | null }[]> {
    return client.unit.findMany({
      where: { id: { in: ids }, isDeleted: false },
      select: { id: true, name: true, nationalUnitCode: true },
    });
  }

  /** Vị trí dùng được làm tham chiếu: chưa xoá mềm. */
  findLocations(client: Prisma.TransactionClient, ids: string[]): Promise<{ id: string }[]> {
    return client.shelfLocation.findMany({ where: { id: { in: ids }, isDeleted: false }, select: { id: true } });
  }

  /** Đường dùng dùng được làm tham chiếu: chưa xoá mềm. */
  findRoute(client: Prisma.TransactionClient, id: string): Promise<{ id: string } | null> {
    return client.administrationRoute.findFirst({ where: { id, isDeleted: false }, select: { id: true } });
  }

  /** Thuốc trong danh mục CSDL Dược dùng được làm tham chiếu: chưa xoá mềm và đang ACTIVE. */
  findActiveDrug(client: Prisma.TransactionClient, id: string): Promise<LinkedDrug | null> {
    return client.drug.findFirst({
      where: { id, isDeleted: false, status: RecordStatus.ACTIVE },
      select: LINKED_DRUG_SELECT,
    });
  }

  /** Các hàng hoá chưa xoá đang trỏ tới thuốc (trừ `excludeProductId`), kèm đơn vị bán chưa xoá. */
  findPacksByDrug(client: Prisma.TransactionClient, drugId: string, excludeProductId?: string): Promise<DrugPack[]> {
    return client.product.findMany({
      where: { drugId, isDeleted: false, ...(excludeProductId && { id: { not: excludeProductId } }) },
      select: {
        code: true,
        units: { where: { isDeleted: false }, select: { unitId: true, conversionRate: true } },
      },
    });
  }

  /** Thay toàn bộ vị trí của sản phẩm (bảng nối không xoá mềm — không có lịch sử cần giữ). */
  async replaceLocations(client: Prisma.TransactionClient, productId: string, locationIds: string[]): Promise<void> {
    await client.productLocation.deleteMany({ where: { productId } });
    if (!locationIds.length) return;
    await client.productLocation.createMany({ data: locationIds.map((locationId) => ({ productId, locationId })) });
  }

  /**
   * Mã vạch đã bị dùng chưa. Xoá mềm nhả mã vạch (null) nên bản ghi đã xoá không còn giữ chỗ; vẫn quét không lọc
   * `isDeleted` để chắc chắn với dữ liệu cũ. Quét cả hai bảng vì ràng buộc unique chéo `products`/`product_units` không có ở tầng CSDL (unique của DB chỉ chặn trong từng bảng).
   */
  async findBarcodeConflict(
    client: Prisma.TransactionClient,
    barcodes: string[],
    exclude: { productId?: string; productUnitIds?: string[] } = {},
  ): Promise<{ barcode: string; source: 'products' | 'product_units' } | null> {
    const wanted = [...new Set(barcodes)];
    if (!wanted.length) return null;

    const product = await client.product.findFirst({
      where: { barcode: { in: wanted }, ...(exclude.productId ? { id: { not: exclude.productId } } : {}) },
      select: { barcode: true },
    });
    if (product?.barcode) return { barcode: product.barcode, source: 'products' };

    const unit = await client.productUnit.findFirst({
      where: {
        barcode: { in: wanted },
        ...(exclude.productUnitIds?.length ? { id: { notIn: exclude.productUnitIds } } : {}),
      },
      select: { barcode: true },
    });
    if (unit?.barcode) return { barcode: unit.barcode, source: 'product_units' };

    return null;
  }

  /**
   * Mã tự sinh tiếp theo. Mỗi lần thử là MỘT câu lệnh: lấy `nextval` và kiểm luôn mã đó đã có chưa (kể cả bản ghi
   * xoá mềm — `code` unique toàn bảng), nên đường thường chỉ tốn một lượt DB. Mã đã bị nhập tay chiếm (vd ai đó gõ
   * "SP0123") thì bỏ qua lấy số kế. Số đã lấy không quay lại khi rollback nên mã có thể hụt số — chỉ cần duy nhất.
   */
  async nextAutoCode(client: Prisma.TransactionClient): Promise<string> {
    const { prefix, sequence, digits } = PRODUCT_CODE_FORMAT;
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
      // Tên sequence lấy từ hằng số trong code, không bao giờ từ input — an toàn khi ghép vào SQL.
      const [row] = await client.$queryRaw<{ code: string; taken: boolean }[]>(Prisma.sql`
        WITH s AS MATERIALIZED (SELECT nextval(${Prisma.raw(`'"${sequence}"'`)})::text AS n),
        c AS (SELECT ${prefix} || lpad(s.n, GREATEST(${digits}::int, length(s.n)), '0') AS code FROM s)
        SELECT c.code, EXISTS (SELECT 1 FROM "products" p WHERE p."code" = c.code) AS taken FROM c`);
      if (!row.taken) return row.code;
    }
    throw new Error(`Không sinh được mã hàng sau ${MAX_CODE_ATTEMPTS} lần thử`);
  }

  createProduct(client: Prisma.TransactionClient, data: Prisma.ProductUncheckedCreateInput): Promise<{ id: string }> {
    return client.product.create({ data, select: { id: true } });
  }

  async createUnits(client: Prisma.TransactionClient, rows: Prisma.ProductUnitUncheckedCreateInput[]): Promise<void> {
    await client.productUnit.createMany({ data: rows });
  }

  /**
   * Nạp toàn bộ ProductUnit của sản phẩm, **kể cả** dòng đã xoá mềm: replace-all cần biết dòng nào
   * phải kích hoạt lại thay vì `create` mới, vì unique `(productId, unitId)` vẫn giữ chỗ.
   */
  findUnitsForReconcile(client: Prisma.TransactionClient, productId: string): Promise<ProductUnitRow[]> {
    return client.productUnit.findMany({
      where: { productId },
      select: {
        id: true,
        unitId: true,
        isDeleted: true,
        conversionRate: true,
        salePrice: true,
        barcode: true,
        nationalUnitCode: true,
        unit: { select: { name: true } },
      },
    });
  }

  /**
   * Các dòng đơn vị (id ProductUnit) đang được bảng giá dùng hoặc đã có trên dòng đơn hàng — đổi quy cách của chúng làm
   * sai giá đã đặt / lịch sử bán. Trả hai tập id để service báo đúng lý do.
   */
  async findUnitsInUse(
    client: Prisma.TransactionClient,
    productUnitIds: string[],
  ): Promise<{ priceBook: Set<string>; sold: Set<string> }> {
    if (!productUnitIds.length) return { priceBook: new Set(), sold: new Set() };
    const [priced, sold] = await Promise.all([
      client.priceBookItem.findMany({
        where: { productUnitId: { in: productUnitIds } },
        select: { productUnitId: true },
        distinct: ['productUnitId'],
      }),
      client.orderItem.findMany({
        where: { productUnitId: { in: productUnitIds } },
        select: { productUnitId: true },
        distinct: ['productUnitId'],
      }),
    ]);
    return {
      priceBook: new Set(priced.map((row) => row.productUnitId)),
      sold: new Set(sold.map((row) => row.productUnitId)),
    };
  }

  /** Trả số dòng đã ghi; 0 nghĩa là sản phẩm không tồn tại hoặc vừa bị xoá mềm. */
  async updateProduct(
    client: Prisma.TransactionClient,
    id: string,
    data: Prisma.ProductUncheckedUpdateInput,
  ): Promise<number> {
    const result = await client.product.updateMany({ where: { id, isDeleted: false }, data });
    return result.count;
  }

  /** Ghi đè một dòng ProductUnit theo id — dùng cho cả cập nhật lẫn kích hoạt lại dòng đã xoá mềm. */
  async updateUnit(
    client: Prisma.TransactionClient,
    id: string,
    data: Prisma.ProductUnitUncheckedUpdateInput,
  ): Promise<void> {
    await client.productUnit.update({ where: { id }, data });
  }

  /**
   * Xoá mềm Product. Ghi được `updatedBy` nên không dùng `softDelete` của repository nền. Mã vạch được **nhả** (null) vì
   * nó gắn với hàng thật, hàng mới có thể dùng lại; mã sản phẩm thì giữ (đã in trên chứng từ cũ). `deletedAt` do
   * service truyền để Product và các dòng đơn vị xoá cùng lúc có chung `updatedAt` — dấu để khôi phục đúng dòng.
   */
  async softDeleteProduct(
    client: Prisma.TransactionClient,
    id: string,
    actorId: string,
    deletedAt: Date = new Date(),
  ): Promise<void> {
    await client.product.update({
      where: { id },
      data: { isDeleted: true, barcode: null, updatedBy: actorId, updatedAt: deletedAt },
    });
  }

  /** Product đã xoá mềm (để khôi phục); `updatedAt` chính là dấu thời điểm xoá. */
  findDeletedWith(client: Prisma.TransactionClient, id: string): Promise<Product | null> {
    return client.product.findFirst({ where: { id, isDeleted: true } });
  }

  /** Các dòng đơn vị đang hoạt động của sản phẩm (để kiểm bất biến sau khi khôi phục). */
  findLiveUnits(
    client: Prisma.TransactionClient,
    productId: string,
  ): Promise<{ unitId: string; conversionRate: number; isBaseUnit: boolean }[]> {
    return client.productUnit.findMany({
      where: { productId, isDeleted: false },
      select: { unitId: true, conversionRate: true, isBaseUnit: true },
    });
  }

  /** Khôi phục Product đã xoá mềm; trả số dòng ghi (0 = không còn ở trạng thái đã xoá). Mã vạch giữ null. */
  async restoreProduct(client: Prisma.TransactionClient, id: string, actorId: string): Promise<number> {
    const result = await client.product.updateMany({
      where: { id, isDeleted: true },
      data: { isDeleted: false, updatedBy: actorId, updatedAt: new Date() },
    });
    return result.count;
  }

  /**
   * Khôi phục các dòng đơn vị đã xoá cùng lúc với Product, không đụng dòng bị loại từ trước. Lần xoá mới ghi cùng một
   * mốc, nhưng dòng xoá trước khi có quy ước đó lệch vài ms (và đồng bộ thuốc có thể làm xê dịch `updatedAt` của
   * Product) nên nhận trong cửa sổ [mốc − 5 s, mốc + 1 s].
   */
  async restoreUnitsDeletedAt(
    client: Prisma.TransactionClient,
    productId: string,
    deletedAt: Date,
    actorId: string,
  ): Promise<number> {
    const result = await client.productUnit.updateMany({
      where: {
        productId,
        isDeleted: true,
        updatedAt: { gte: new Date(deletedAt.getTime() - 5_000), lte: new Date(deletedAt.getTime() + 1_000) },
      },
      data: { isDeleted: false, updatedBy: actorId, updatedAt: new Date() },
    });
    return result.count;
  }

  /**
   * Sản phẩm đã từng đi vào kho (có lô hoặc dòng phiếu nhập, kể cả đã huỷ). Khi đó đổi đơn vị cơ bản làm sai toàn bộ
   * tồn và sổ kho đang đếm theo đơn vị cũ.
   */
  async hasInventoryHistory(client: Prisma.TransactionClient, productId: string): Promise<boolean> {
    const [batches, receiptLines] = await Promise.all([
      client.stockBatch.count({ where: { productId } }),
      client.goodsReceiptItem.count({ where: { productId } }),
    ]);
    return batches + receiptLines > 0;
  }

  /**
   * Sản phẩm còn hàng hoặc còn chứng từ kho đang mở (phiếu nhập nháp, điều chuyển chưa xong, điều chỉnh nháp) —
   * xoá lúc này để lại hàng/chứng từ trỏ vào một sản phẩm "không tồn tại".
   */
  async hasOpenInventory(client: Prisma.TransactionClient, productId: string): Promise<boolean> {
    const [stock, draftReceipts, openTransfers, draftAdjustments] = await Promise.all([
      client.stockBatch.count({ where: { productId, quantityOnHand: { gt: 0 } } }),
      client.goodsReceiptItem.count({
        where: { productId, isDeleted: false, receipt: { status: ReceiptStatus.DRAFT } },
      }),
      client.stockTransferItem.count({
        where: {
          productId,
          isDeleted: false,
          transfer: { status: { in: [TransferStatus.PENDING, TransferStatus.IN_TRANSIT] } },
        },
      }),
      client.stockAdjustmentItem.count({
        where: { productId, isDeleted: false, adjustment: { status: ReceiptStatus.DRAFT } },
      }),
    ]);
    return stock + draftReceipts + openTransfers + draftAdjustments > 0;
  }

  /** Xoá mềm dòng bị loại khỏi payload. Ghi được `updatedBy` nên không dùng `softDeleteMany` của base. */
  async softDeleteUnits(
    client: Prisma.TransactionClient,
    ids: string[],
    actorId: string,
    deletedAt: Date = new Date(),
  ): Promise<void> {
    if (!ids.length) return;

    // Nhả mã vạch cùng lúc xoá: mã gắn với hàng thật, dòng đã xoá không được giữ chỗ.
    await client.productUnit.updateMany({
      where: { id: { in: ids }, isDeleted: false },
      data: { isDeleted: true, barcode: null, updatedBy: actorId, updatedAt: deletedAt },
    });
  }
}
