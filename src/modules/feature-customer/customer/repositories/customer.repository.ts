import { Injectable } from '@nestjs/common';
import { Customer, CustomerBranch, OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { escapeLike } from 'src/common/utils/like-pattern.util';
import { normalizePhoneSearch } from 'src/common/utils/phone.util';
import { CUSTOMER_SEARCH_LIMIT } from '../../core/customer.constants';
import { customerInclude, type CustomerRow } from '../dtos/customer.response';

/** Số lần thử lại khi mã tự sinh trùng với mã khách nhập tay (`KH000123` gõ trước khi sequence tới). */
const MAX_CODE_ATTEMPTS = 5;

/** Điều kiện "chi nhánh này thấy khách": có dòng `customer_branches`. `undefined` (toàn chuỗi) = không giới hạn. */
export function visibleToBranch(branchId?: string): Prisma.CustomerWhereInput {
  return branchId ? { branches: { some: { branchId } } } : {};
}

@Injectable()
export class CustomerRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Khách chưa xoá mà chi nhánh `branchId` thấy (toàn chuỗi: `undefined`). */
  findVisibleWith(tx: Prisma.TransactionClient, id: string, branchId?: string): Promise<Customer | null> {
    return tx.customer.findFirst({ where: { id, isDeleted: false, ...visibleToBranch(branchId) } });
  }

  /** Theo SĐT, kể cả khách đã xoá mềm / ngừng hoạt động (chúng vẫn giữ SĐT duy nhất). */
  findByPhone(client: Prisma.TransactionClient | PrismaService, phone: string): Promise<Customer | null> {
    return client.customer.findUnique({ where: { phone } });
  }

  findRowByPhone(phone: string, branchId?: string): Promise<CustomerRow | null> {
    return this.prisma.customer.findUnique({ where: { phone }, include: customerInclude(branchId) });
  }

  findRowsByIds(ids: string[], branchId?: string): Promise<CustomerRow[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.prisma.customer.findMany({
      where: { id: { in: ids }, isDeleted: false },
      include: customerInclude(branchId),
    });
  }

  /** Ô tìm khách ở POS: tên, mã hoặc một phần SĐT, chỉ khách đã liên kết chi nhánh (toàn chuỗi: mọi khách). */
  searchRows(q: string, branchId?: string): Promise<CustomerRow[]> {
    const keyword = escapeLike(normalizePhoneSearch(q.trim()));
    return this.prisma.customer.findMany({
      where: {
        isDeleted: false,
        ...visibleToBranch(branchId),
        OR: [
          { name: { contains: keyword, mode: 'insensitive' } },
          { phone: { contains: keyword } },
          { code: { contains: keyword, mode: 'insensitive' } },
        ],
      },
      include: customerInclude(branchId),
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: CUSTOMER_SEARCH_LIMIT,
    });
  }

  /** Người đã tạo khách mà chi nhánh thấy - cho bộ lọc "Người tạo". */
  async findCreators(branchId?: string): Promise<{ id: string; name: string }[]> {
    const users = await this.prisma.user.findMany({
      where: { customersCreated: { some: { isDeleted: false, ...visibleToBranch(branchId) } } },
      select: { id: true, fullName: true },
      orderBy: { fullName: 'asc' },
    });
    return users.map((u) => ({ id: u.id, name: u.fullName }));
  }

  createWith(tx: Prisma.TransactionClient, data: Prisma.CustomerUncheckedCreateInput): Promise<Customer> {
    return tx.customer.create({ data });
  }

  updateWith(tx: Prisma.TransactionClient, id: string, data: Prisma.CustomerUncheckedUpdateInput): Promise<Customer> {
    return tx.customer.update({ where: { id }, data });
  }

  /** Xoá cứng dòng khách; `customer_branches` và `customer_addresses` tự xoá theo (FK Cascade). */
  async deleteWith(tx: Prisma.TransactionClient, id: string): Promise<void> {
    await tx.customer.delete({ where: { id } });
  }

  /**
   * Khoá dòng khách đến hết transaction: xoá khách xếp hàng sau đơn đang tạo (FK của đơn cũng khoá dòng này),
   * nên đếm đơn không bỏ sót đơn vừa commit.
   */
  async lockRow(tx: Prisma.TransactionClient, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT "id" FROM "customers" WHERE "id" = ${id}::uuid AND "isDeleted" = false FOR UPDATE`,
    );
    return rows.length > 0;
  }

  /** Số đơn của khách (mọi trạng thái, kể cả đã huỷ): còn đơn thì chỉ được ngừng hoạt động, không xoá. */
  countOrders(tx: Prisma.TransactionClient, id: string): Promise<number> {
    return tx.order.count({ where: { customerId: id } });
  }

  findBranchLinkWith(tx: Prisma.TransactionClient, customerId: string, branchId: string): Promise<CustomerBranch | null> {
    return tx.customerBranch.findUnique({ where: { customerId_branchId: { customerId, branchId } } });
  }

  updateBranchLinkWith(
    tx: Prisma.TransactionClient,
    customerId: string,
    branchId: string,
    data: Prisma.CustomerBranchUncheckedUpdateInput,
  ): Promise<CustomerBranch> {
    return tx.customerBranch.update({ where: { customerId_branchId: { customerId, branchId } }, data });
  }

  /** Nhóm còn tồn tại và thuộc đúng chi nhánh. */
  async groupInBranchWith(tx: Prisma.TransactionClient, groupId: string, branchId: string): Promise<boolean> {
    return (await tx.customerGroup.count({ where: { id: groupId, branchId, isDeleted: false } })) > 0;
  }

  async branchExistsWith(tx: Prisma.TransactionClient, branchId: string): Promise<boolean> {
    return (await tx.branch.count({ where: { id: branchId, isDeleted: false } })) > 0;
  }

  /**
   * Mã `KH` + 6 số từ `customer_code_seq`. Số vượt 999999 giữ nguyên mọi chữ số (không cắt như `lpad`).
   * Bỏ qua mã đã bị khách khác chiếm (mã nhập tay) bằng cách lấy số tiếp theo.
   */
  async nextCodeWith(tx: Prisma.TransactionClient): Promise<string> {
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
      const rows = await tx.$queryRaw<{ code: string }[]>(
        Prisma.sql`SELECT 'KH' || repeat('0', GREATEST(0, 6 - length(s.n::text))) || s.n::text AS code FROM (SELECT nextval('customer_code_seq') AS n) s`,
      );
      const code = rows[0].code;
      if ((await tx.customer.count({ where: { code } })) === 0) return code;
    }
    throw new Error('Không sinh được mã khách hàng chưa dùng');
  }

  /** Đơn của khách ở chi nhánh (toàn chuỗi: mọi chi nhánh), mới nhất trước. */
  async findOrdersPage(customerId: string, page: number, pageSize: number, branchId?: string) {
    const where: Prisma.OrderWhereInput = { customerId, isDeleted: false, ...(branchId ? { branchId } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        select: {
          id: true,
          code: true,
          status: true,
          totalAmount: true,
          createdAt: true,
          completedAt: true,
          branch: { select: { name: true } },
          staff: { select: { fullName: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: pageSize,
        skip: (page - 1) * pageSize,
      }),
      this.prisma.order.count({ where }),
    ]);
    return {
      total,
      items: rows.map((o) => ({
        id: o.id,
        code: o.code,
        soldAt: (o.completedAt ?? o.createdAt).toISOString(),
        branchName: o.branch.name,
        createdByName: o.staff?.fullName ?? '',
        total: Number(o.totalAmount),
        status: o.status as OrderStatus,
      })),
    };
  }
}
