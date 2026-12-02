import { Injectable } from '@nestjs/common';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { normalizePhoneSearch } from 'src/common/utils/phone.util';
import { resolveBranchScope, scopedBranchFilter } from '../../feature-auth/permission/branch-scope';
import { CustomerOrdersQuery, CustomerQuery, CustomerSearchQuery } from './dtos/customer.query';
import { toCustomerDto, toCustomerListItemDto, type CustomerListItemDto } from './dtos/customer.response';
import { CustomerListWithTotalsRepository } from './repositories/customer-list-with-totals.repository';
import { CustomerRepository } from './repositories/customer.repository';

/**
 * Đọc khách theo chi nhánh. Phạm vi do server ép: nhân viên chi nhánh luôn bị khoá vào chi nhánh mình (gửi chi nhánh
 * khác -> 1506); ADMIN toàn chuỗi chọn chi nhánh hoặc xem toàn chuỗi (khi đó nhóm/ghi chú trả null).
 */
@Injectable()
export class CustomerListService {
  constructor(
    private readonly totals: CustomerListWithTotalsRepository,
    private readonly customers: CustomerRepository,
  ) {}

  async list(query: CustomerQuery, actor: RequestActor) {
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), query.branchId);
    const keyword = query.keyword?.trim();
    const result = await this.totals.findPage({
      branchId,
      keyword: keyword ? normalizePhoneSearch(keyword) : undefined,
      groupId: query.groupId,
      status: query.status,
      createdBy: query.createdBy,
      createdFrom: query.createdFrom,
      createdTo: query.createdTo,
      sort: query.sort,
      page: query.page,
      pageSize: query.pageSize,
    });
    const items = await this.attach(result.rows, branchId);
    return {
      items,
      total: result.total,
      page: query.page,
      pageSize: query.pageSize,
      summary: {
        currentDebt: 0,
        totalSales: result.summary.totalSales,
        totalSalesNet: result.summary.totalSales,
      },
    };
  }

  /**
   * Chi tiết một khách (cùng dạng dòng danh sách). Nhân viên chi nhánh chỉ thấy khách đã liên kết chi nhánh mình
   * (join `customer_branches` nằm ngay trong truy vấn); khách ngoài phạm vi -> 1600, không lộ là có.
   */
  async getDetail(id: string, actor: RequestActor, requestedBranchId?: string): Promise<CustomerListItemDto> {
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), requestedBranchId);
    const result = await this.totals.findPage({ branchId, ids: [id], page: 1, pageSize: 1 });
    const [item] = await this.attach(result.rows, branchId);
    if (!item) throw this.notFound();
    return item;
  }

  /** Ô tìm khách ở POS: tên hoặc một phần SĐT, chỉ khách đã liên kết chi nhánh làm việc, tối đa 20 dòng. */
  async search(query: CustomerSearchQuery, actor: RequestActor) {
    const q = query.q.trim();
    if (!q) return [];
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), query.branchId);
    const rows = await this.customers.searchRows(q, branchId);
    return rows.map((row) => toCustomerDto(row, { branchView: Boolean(branchId) }));
  }

  /** Người đã tạo khách trong phạm vi - cho bộ lọc. */
  creators(query: { branchId?: string }, actor: RequestActor) {
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), query.branchId);
    return this.customers.findCreators(branchId);
  }

  /** Đơn của khách ở chi nhánh đang xem (toàn chuỗi: mọi chi nhánh). Khách ngoài phạm vi -> 1600. */
  async orders(id: string, query: CustomerOrdersQuery, actor: RequestActor) {
    const branchId = scopedBranchFilter(resolveBranchScope(actor.user), query.branchId);
    const visible = await this.totals.findPage({ branchId, ids: [id], page: 1, pageSize: 1 });
    if (visible.rows.length === 0) throw this.notFound();
    const page = await this.customers.findOrdersPage(id, query.page, query.pageSize, branchId);
    return { items: page.items, total: page.total, page: query.page, pageSize: query.pageSize };
  }

  /** Nạp cột đầy đủ + nhóm + người tạo, giữ đúng thứ tự do SQL sắp xếp. */
  private async attach(
    rows: { id: string; totalSales: number; lastTransactionAt: Date | null }[],
    branchId: string | undefined,
  ): Promise<CustomerListItemDto[]> {
    const found = await this.customers.findRowsByIds(
      rows.map((r) => r.id),
      branchId,
    );
    const byId = new Map(found.map((c) => [c.id, c] as const));
    return rows.flatMap((r) => {
      const row = byId.get(r.id);
      return row ? [toCustomerListItemDto(row, r, { branchView: Boolean(branchId) })] : [];
    });
  }

  private notFound(): ErrorException {
    return new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Khách hàng không tồn tại' });
  }
}
