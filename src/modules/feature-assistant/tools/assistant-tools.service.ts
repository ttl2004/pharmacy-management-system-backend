import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { resolveBranchScope, scopedBranchFilter } from '../../feature-auth/permission/branch-scope';
import { BranchProductSearchService } from '../../feature-inventory/stock/branch-product-search.service';
import { StockQueryService } from '../../feature-inventory/stock/stock-query.service';
import { summarizeStockLots, type StockSummary } from './stock-lots-summary';
import { querySuggestedDrugs, type SuggestedDrugRow } from './suggested-drugs.query';

const SEARCH_LIMIT = 5;
/** Dư so với số thẻ FE hiện: ADMIN tìm cả chuỗi còn FE lọc theo tồn của chi nhánh đang chọn. */
const SUGGEST_LIMIT = 10;
const LOT_LIMIT = 20;
/** Một thuốc ở cả chuỗi: mỗi chi nhánh một dòng tồn, 100 là trần trang của API. */
const BRANCH_ROW_LIMIT = 100;

/** Công cụ đọc dữ liệu mà AI gọi thay người hỏi. Chỉ ghép lại service sẵn có, phạm vi chi nhánh do chúng áp. */
@Injectable()
export class AssistantToolsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly productSearch: BranchProductSearchService,
    private readonly stock: StockQueryService,
  ) {}

  /** Tìm trong cả danh mục (kể cả hàng chi nhánh chưa từng nhập) để kiểm được tương tác với thuốc khách đang dùng. */
  async findProducts(keyword: string, actor: RequestActor) {
    const { hits } = await this.productSearch.search({ q: keyword, scope: 'chain', limit: SEARCH_LIMIT }, actor);
    return {
      items: hits.map((hit) => ({
        productId: hit.id,
        name: hit.name,
        code: hit.code,
        unit: hit.unit.name,
        qtyOnHand: hit.qtyOnHand,
        drugId: hit.drugId,
        registrationNumber: hit.registrationNumber,
        type: hit.type,
      })),
    };
  }

  /** Hàng còn tồn theo từng hoạt chất AI khuyên dùng; một hàng khớp nhiều hoạt chất chỉ trả một lần. */
  async suggestDrugs(ingredients: string[], avoid: string[], actor: RequestActor) {
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user)) ?? null;
    const items = new Map<string, SuggestedDrugRow & { hoatChat: string }>();
    for (const hoatChat of ingredients) {
      const filter = { ingredient: hoatChat, avoid, branchId, limit: SUGGEST_LIMIT };
      for (const row of await querySuggestedDrugs(this.prisma, filter)) {
        if (!items.has(row.productId)) items.set(row.productId, { ...row, hoatChat });
      }
    }
    return { items: [...items.values()] };
  }

  async stockOf(productId: string, actor: RequestActor): Promise<StockSummary> {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, isDeleted: false },
      select: { id: true, name: true, baseUnit: { select: { name: true } } },
    });
    if (!product) {
      throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Hàng hoá không tồn tại' });
    }
    const [totals, batches] = await Promise.all([
      this.stock.listProducts({ productId, page: 1, limit: BRANCH_ROW_LIMIT }, actor),
      this.stock.listBatches({ productId, inStockOnly: true, page: 1, limit: LOT_LIMIT }, actor),
    ]);
    return summarizeStockLots({
      product: { id: product.id, name: product.name, unit: product.baseUnit.name },
      totals: totals.hits,
      batches: batches.hits,
      totalBatches: batches.total,
      wholeChain: resolveBranchScope(actor.user).kind === 'ALL',
    });
  }
}
