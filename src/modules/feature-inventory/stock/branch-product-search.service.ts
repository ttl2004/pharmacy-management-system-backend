import { Injectable } from '@nestjs/common';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { resolveBranchScope, scopedBranchFilter } from 'src/modules/feature-auth/permission/branch-scope';
import { PermissionService } from 'src/modules/feature-auth/permission/permission.service';
import { canSeeCost } from '../core/cost-visibility';
import { DEFAULT_SEARCH_LIMIT, type BranchProductSearchQuery } from './dtos/branch-product-search.dto';
import { BranchProductSearchRepository, type ProductHitRow } from './repositories/branch-product-search.repository';

export type ProductHit = Omit<ProductHitRow, 'avgCost'> & {
  /** Giá nhập cuối (đơn vị gốc); null = chưa có phiếu nhập CONFIRMED hoặc không được xem giá vốn. */
  lastPurchaseCost: number | null;
  /** Giá vốn (đơn vị gốc); null = hết lô AVAILABLE có tồn hoặc không được xem giá vốn. */
  avgCost: number | null;
};

/**
 * Tìm hàng cho các màn soạn phiếu kho (`GET /stock/branch-products/search`).
 * Phạm vi chi nhánh như `GET /stock/branch-products`: PM/nhân viên bị ép về chi nhánh mình (chi nhánh khác → 1506);
 * ADMIN/SUPER_ADMIN không gửi `branchId` = cả chuỗi. Giá nhập cuối / giá vốn = null với người không được xem giá vốn (K8).
 */
@Injectable()
export class BranchProductSearchService {
  constructor(
    private readonly repository: BranchProductSearchRepository,
    private readonly permissions: PermissionService,
  ) {}

  async search(query: BranchProductSearchQuery, actor: RequestActor) {
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), query.branchId) ?? null;
    const limit = query.limit ?? DEFAULT_SEARCH_LIMIT;
    const rows = await this.repository.search({
      q: (query.q ?? '').trim(),
      branchId,
      scope: query.scope,
      limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    const hits = await this.withCost(page, branchId, actor);
    return { hits, limit, hasMore: rows.length > limit, branchId, scope: query.scope };
  }

  /** Gắn giá nhập cuối; che hai giá khi người gọi không được xem giá vốn. Giữ thứ tự và số phần tử của `rows`. */
  private async withCost(rows: ProductHitRow[], branchId: string | null, actor: RequestActor): Promise<ProductHit[]> {
    const showCost = await canSeeCost(this.permissions, actor.user);
    const last = showCost
      ? await this.repository.findLastPurchase(branchId, [...new Set(rows.map((r) => r.id))])
      : new Map<string, number>();
    return rows.map((row) => ({
      ...row,
      avgCost: showCost ? row.avgCost : null,
      lastPurchaseCost: showCost ? (last.get(row.id) ?? null) : null,
    }));
  }
}
