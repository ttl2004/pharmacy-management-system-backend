import type { AuditEntry } from 'src/providers/audit-log/audit-log.types';

/** Sửa giá chung ghi vào sản phẩm (giá chung là `product_units.salePrice`), cùng entityType với nhật ký sản phẩm. */
const PRODUCT_AUDIT_ENTITY = 'products';

/**
 * Sửa giá chung của một đơn vị bán: ghi lên sản phẩm (danh mục toàn chuỗi → `[]`), kèm đơn vị để biết dòng nào đổi.
 * `amount` = giá mới.
 */
export function generalPriceChangedEntry(
  product: { id: string; code: string; name: string },
  unitId: string,
  before: number,
  after: number,
): AuditEntry {
  return {
    event: 'PRODUCT.PRICE_CHANGED',
    entityType: PRODUCT_AUDIT_ENTITY,
    entityId: product.id,
    entityLabel: product.code,
    branchIds: [],
    before: { unitId, salePrice: before },
    after: { unitId, salePrice: after },
    amount: BigInt(after),
    searchTerms: [product.code, product.name],
  };
}
