import { Injectable } from '@nestjs/common';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import type { JwtUser } from '../../feature-auth/authz/types/authz.types';
import { resolveBranchScope } from '../../feature-auth/permission/branch-scope';
import { permissionError } from '../../feature-auth/permission/permission.error';
import { PriceRowsQuery, SetGeneralPriceRequest } from './dtos/price-book-rows.request';
import { generalPriceChangedEntry } from './price-book-audit';
import {
  PriceBookRowsRepository,
  type PriceRowsFilter,
  type RawPriceRow,
} from './repositories/price-book-rows.repository';

const DEFAULT_PAGE_SIZE = 15;

/** Một dòng trang Thiết lập giá. `drugId` = sản phẩm, `unitId` = id đơn vị tính. */
export interface PriceRowResponse {
  drugId: string;
  unitId: string;
  code: string;
  name: string;
  unitName: string;
  factor: number;
  generalPrice: number;
}

const toResponse = (row: RawPriceRow): PriceRowResponse => ({
  drugId: row.productId,
  unitId: row.unitId,
  code: row.code,
  name: row.name,
  unitName: row.unitName,
  factor: row.factor,
  generalPrice: row.generalPrice,
});

const toFilter = (query: PriceRowsQuery): PriceRowsFilter => ({
  codes: query.codes ?? [],
  code: query.code || undefined,
  name: query.name || undefined,
  categoryIds: query.categoryIds ?? [],
});

/**
 * Giá chung (`product_units.salePrice`) là dữ liệu toàn chuỗi: mọi thao tác ở đây chỉ vai trò toàn chuỗi (ADMIN,
 * SUPER_ADMIN); vai trò khác → 403 dù có `product:read` / `price-book:update`.
 */
function assertChainWide(user: JwtUser): void {
  if (resolveBranchScope(user).kind !== 'ALL') {
    throw permissionError(ErrorCode.PERMISSION_DENIED, 'Chỉ quản trị toàn chuỗi mới được xem và sửa giá chung');
  }
}

@Injectable()
export class PriceBookRowsService {
  constructor(
    private readonly rowsRepository: PriceBookRowsRepository,
    private readonly audit: AuditLogService,
  ) {}

  async listRows(query: PriceRowsQuery, user: JwtUser) {
    assertChainWide(user);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    const { items, total } = await this.rowsRepository.findPage(toFilter(query), page, pageSize);
    return { items: items.map(toResponse), total, page, pageSize };
  }

  /** Phân trang theo thuốc khớp bộ lọc, kèm tất cả đơn vị bán của từng thuốc (đủ đơn vị, không chỉ đơn vị khớp lọc). */
  async listGroupedRows(query: PriceRowsQuery, user: JwtUser) {
    assertChainWide(user);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    // Mọi bộ lọc đều theo sản phẩm → một lần đọc đã có đủ đơn vị bán của từng thuốc khớp.
    const units = await this.rowsRepository.findAll(toFilter(query));
    if (!units.length) return { items: [], total: 0, page, pageSize };

    const byProduct = new Map<string, RawPriceRow[]>();
    for (const unit of units) {
      const group = byProduct.get(unit.productId);
      if (group) group.push(unit);
      else byProduct.set(unit.productId, [unit]);
    }
    const groups = [...byProduct.values()].sort((a, b) => a[0].code.localeCompare(b[0].code));
    const pageGroups = groups.slice((page - 1) * pageSize, page * pageSize);
    const items = pageGroups.map((group) => {
      group.sort((a, b) => a.factor - b.factor);
      const { productId, code, name } = group[0];
      return { drugId: productId, code, name, units: group.map(toResponse) };
    });
    return { items, total: groups.length, page, pageSize };
  }

  async setGeneralPrice(dto: SetGeneralPriceRequest, actor: RequestActor): Promise<{ ok: true }> {
    assertChainWide(actor.user);
    await this.rowsRepository.transaction(async (tx) => {
      const unit = await this.rowsRepository.findProductUnit(dto.drugId, dto.unitId, tx);
      if (!unit)
        throw new ErrorException({ code: ErrorCode.INVALID_REFERENCE, message: 'Đơn vị không thuộc hàng này' });
      if (unit.salePrice === dto.price) return;
      await this.rowsRepository.setGeneralPrice(tx, unit.id, dto.price, actor.user.userId);
      const product = { id: dto.drugId, code: unit.product.code, name: unit.product.name };
      await this.audit.record(tx, auditActorOf(actor), [
        generalPriceChangedEntry(product, dto.unitId, unit.salePrice, dto.price),
      ]);
    });
    return { ok: true };
  }
}
