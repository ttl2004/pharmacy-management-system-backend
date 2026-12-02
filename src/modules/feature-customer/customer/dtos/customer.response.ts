import { Gender, Prisma } from '@prisma/client';

/** Quan hệ cần nạp để dựng một khách: người tạo + dòng `customer_branches` của chi nhánh đang xem (hoặc sớm nhất). */
export function customerInclude(branchId?: string) {
  return {
    createdByUser: { select: { id: true, fullName: true } },
    branches: {
      where: branchId ? { branchId } : undefined,
      orderBy: { firstSeenAt: 'asc' as const },
      take: 1,
      include: { group: { select: { id: true, name: true } }, branch: { select: { id: true, name: true } } },
    },
  } satisfies Prisma.CustomerInclude;
}

export type CustomerRow = Prisma.CustomerGetPayload<{ include: ReturnType<typeof customerInclude> }>;

/** Dạng phẳng khớp contract FE `customerSchema` (enum chữ thường, ô trống là chuỗi rỗng). */
export interface CustomerDto {
  id: string;
  code: string;
  name: string;
  phone: string;
  email: string;
  /** YYYY-MM-DD */
  birthday: string | null;
  gender: 'male' | 'female' | null;
  address: string;
  ward: string;
  province: string;
  /** Nhóm và ghi chú thuộc CHI NHÁNH ĐANG XEM; null khi xem toàn chuỗi hoặc chưa liên kết chi nhánh. */
  groupId: string | null;
  groupName: string | null;
  note: string | null;
  type: 'individual' | 'company';
  companyName: string;
  taxCode: string;
  idNumber: string;
  /** Chi nhánh đang xem (hoặc chi nhánh khách xuất hiện sớm nhất khi xem toàn chuỗi); null nếu chưa liên kết. */
  branchId: string | null;
  branchName: string;
  isActive: boolean;
  createdAt: string;
  createdBy: string | null;
  createdByName: string;
}

export interface CustomerListItemDto extends CustomerDto {
  /** Tổng đơn COMPLETED ở chi nhánh đang lọc (toàn chuỗi thì cộng mọi chi nhánh). */
  totalSales: number;
  /** Chưa có trả hàng bán nên bằng `totalSales`. */
  totalSalesNet: number;
  /** Chưa làm công nợ khách: luôn 0. */
  currentDebt: number;
  lastTransactionAt: string | null;
}

export interface CustomerSalesTotals {
  totalSales: number;
  lastTransactionAt: Date | null;
}

const GENDER_OUT: Partial<Record<Gender, 'male' | 'female'>> = { MALE: 'male', FEMALE: 'female' };

export interface MapOptions {
  /** true = đang xem theo một chi nhánh, lấy nhóm/ghi chú từ dòng liên kết; false = toàn chuỗi, để null. */
  branchView: boolean;
  /**
   * true = người xem chưa liên kết chi nhánh với khách (tra trọn SĐT ở POS): chỉ lộ mã, tên, SĐT, trạng thái;
   * email, ngày sinh, địa chỉ, CCCD... của khách chi nhánh khác không lộ.
   */
  redacted?: boolean;
}

export function toCustomerDto(row: CustomerRow, options: MapOptions): CustomerDto {
  const link = row.branches[0];
  const redacted = options.redacted === true;
  const keep = <T>(value: T, empty: T): T => (redacted ? empty : value);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    phone: row.phone,
    email: keep(row.email ?? '', ''),
    birthday: keep(row.birthday ? row.birthday.toISOString().slice(0, 10) : null, null),
    gender: keep(row.gender ? (GENDER_OUT[row.gender] ?? null) : null, null),
    address: keep(row.address ?? '', ''),
    ward: keep(row.ward ?? '', ''),
    province: keep(row.province ?? '', ''),
    groupId: options.branchView && link ? link.groupId : null,
    groupName: options.branchView && link?.group ? link.group.name : null,
    note: options.branchView && link ? (link.note ?? '') : null,
    type: row.type === 'COMPANY' ? 'company' : 'individual',
    companyName: keep(row.companyName ?? '', ''),
    taxCode: keep(row.taxCode ?? '', ''),
    idNumber: keep(row.idNumber ?? '', ''),
    branchId: link ? link.branchId : null,
    branchName: link ? link.branch.name : '',
    isActive: row.status === 'ACTIVE',
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    createdByName: row.createdByUser?.fullName ?? '',
  };
}

export function toCustomerListItemDto(row: CustomerRow, totals: CustomerSalesTotals, options: MapOptions): CustomerListItemDto {
  return {
    ...toCustomerDto(row, options),
    totalSales: totals.totalSales,
    totalSalesNet: totals.totalSales,
    currentDebt: 0,
    lastTransactionAt: totals.lastTransactionAt ? totals.lastTransactionAt.toISOString() : null,
  };
}
