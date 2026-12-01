import { Injectable } from '@nestjs/common';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { resolveBranchScope, scopedBranchFilter } from 'src/modules/feature-auth/permission/branch-scope';
import { PermissionService } from 'src/modules/feature-auth/permission/permission.service';
import { canSeeCost } from '../core/cost-visibility';
import { badRequest } from '../core/inventory.error';
import {
  DEFAULT_SEARCH_LIMIT,
  MAX_RESOLVE_CODES,
  type BranchProductSearchQuery,
  type BranchProductSearchScope,
  type ResolveBranchProductsBody,
} from './dtos/branch-product-search.dto';
import { BranchProductSearchRepository, type ProductHitRow } from './repositories/branch-product-search.repository';

export type ProductHit = Omit<ProductHitRow, 'avgCost'> & {
  /** Giá nhập cuối (đơn vị gốc); null = chưa có phiếu nhập CONFIRMED hoặc không được xem giá vốn. */
  lastPurchaseCost: number | null;
  /** Giá vốn (đơn vị gốc); null = hết lô AVAILABLE có tồn hoặc không được xem giá vốn. */
  avgCost: number | null;
};

export type ResolveStatus = 'found' | 'not_found' | 'not_in_branch' | 'out_of_stock' | 'inactive';

export interface ResolveItem {
  code: string;
  status: ResolveStatus;
  matchedBy: 'code' | 'barcode' | null;
  drug?: ProductHit;
}

/** Chuẩn hoá mã: bỏ khoảng trắng đầu/cuối VÀ gộp khoảng trắng bên trong thành một dấu cách (FE `cleanCode` làm y hệt), bỏ dòng trống, bỏ trùng KHÔNG phân biệt hoa thường (giữ lần xuất hiện đầu). */
export function normalizeCodes(codes: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of codes) {
    const code = raw.trim().replace(/\s+/g, ' ');
    const key = code.toLowerCase();
    if (!code || seen.has(key)) continue;
    seen.add(key);
    out.push(code);
  }
  return out;
}

/** Trạng thái của một hàng đã khớp theo phạm vi phiếu. Hàng ngừng kinh doanh luôn là `inactive`. */
export function statusOf(
  row: Pick<ProductHitRow, 'status' | 'hasLot' | 'qtyOnHand'>,
  scope: BranchProductSearchScope,
): ResolveStatus {
  if (row.status !== 'ACTIVE') return 'inactive';
  if (scope === 'chain') return 'found';
  if (!row.hasLot) return 'not_in_branch';
  if (scope === 'branch-in-stock' && row.qtyOnHand <= 0) return 'out_of_stock';
  return 'found';
}

/**
 * Tìm hàng và tra nhiều mã cho các màn soạn phiếu kho (`GET /stock/branch-products/search`, `POST .../resolve`).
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

  async resolve(body: ResolveBranchProductsBody, actor: RequestActor) {
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), body.branchId) ?? null;
    const codes = normalizeCodes(body.codes);
    if (codes.length > MAX_RESOLVE_CODES) {
      throw badRequest(`Tối đa ${MAX_RESOLVE_CODES} mã hàng mỗi lần tra (đang gửi ${codes.length} mã khác nhau)`);
    }
    const rows = await this.repository.resolve(codes, branchId);
    const hits = await this.withCost(rows, branchId, actor);
    const byCode = new Map(rows.map((row, i) => [row.inputCode, { row, hit: hits[i] }]));
    const items: ResolveItem[] = codes.map((code) => {
      const found = byCode.get(code);
      if (!found) return { code, status: 'not_found', matchedBy: null };
      return {
        code,
        status: statusOf(found.row, body.scope),
        matchedBy: found.row.matchedBy,
        drug: found.hit,
      };
    });
    return { branchId, scope: body.scope, total: items.length, items };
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
