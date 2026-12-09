import { Injectable } from '@nestjs/common';
import { OrderChannel, OrderStatus, Prisma, RecordStatus } from '@prisma/client';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { PrismaService } from 'src/common/databases/prisma.service';
import { nextCustomerCode } from 'src/modules/feature-customer/core/customer-code';
import type { SellableUnit } from '../../core/order-lines';

const BRANCH_BRIEF = { select: { id: true, code: true, name: true } } as const;
const USER_BRIEF = { select: { id: true, fullName: true } } as const;

const ORDER_LIST_SELECT = {
  id: true,
  code: true,
  channel: true,
  status: true,
  paymentStatus: true,
  totalAmount: true,
  priceBookId: true,
  priceBookName: true,
  createdAt: true,
  completedAt: true,
  cancelledAt: true,
  branch: BRANCH_BRIEF,
  customer: { select: { id: true, name: true, phone: true } },
  staff: USER_BRIEF,
  _count: { select: { items: { where: { isDeleted: false } } } },
} satisfies Prisma.OrderSelect;

const ORDER_DETAIL_SELECT = {
  ...ORDER_LIST_SELECT,
  branchId: true,
  subtotalAmount: true,
  shippingFee: true,
  discountAmount: true,
  interactionOverride: true,
  prescriptionCode: true,
  prescriberName: true,
  prescriptionImageUrl: true,
  prescribedAt: true,
  prescriptionFacility: true,
  prescriptionDiagnosis: true,
  note: true,
  cancelReason: true,
  confirmedAt: true,
  updatedAt: true,
  // Chỉ để suy ra `cancelledByUser` (xem `toDetail`) — không lộ ra response dưới tên này.
  updatedByUser: USER_BRIEF,
  items: {
    where: { isDeleted: false },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      productId: true,
      productUnitId: true,
      productName: true,
      unitName: true,
      conversionRate: true,
      quantity: true,
      baseQuantity: true,
      unitPrice: true,
      totalPrice: true,
      forWhom: true,
      priceBookId: true,
      priceBookName: true,
      batches: {
        orderBy: { id: 'asc' },
        select: {
          id: true,
          quantity: true,
          unitCost: true,
          batch: { select: { id: true, batchNumber: true, expiryDate: true } },
        },
      },
    },
  },
  payments: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      kind: true,
      method: true,
      amount: true,
      status: true,
      transactionCode: true,
      paidAt: true,
      createdAt: true,
      createdByUser: USER_BRIEF,
    },
  },
} satisfies Prisma.OrderSelect;

type OrderDetailRow = Prisma.OrderGetPayload<{ select: typeof ORDER_DETAIL_SELECT }>;

/** Chi tiết đơn: `cancelledByUser` = người huỷ (chỉ khi CANCELLED, ngược lại null). */
export type OrderDetail = Omit<OrderDetailRow, 'updatedByUser'> & {
  cancelledByUser: { id: string; fullName: string } | null;
};

/**
 * Người huỷ = `updatedByUser` của đơn, chỉ khi đơn CANCELLED — không thêm cột. Đúng vì huỷ (kể cả huỷ hoá đơn đã thu và
 * job tự huỷ) là lần ghi CUỐI lên đơn: mọi thao tác ghi đơn đều là `claim` yêu cầu PENDING/COMPLETED, nên đơn CANCELLED
 * không còn bị ghi lại (rollup/yêu thích chỉ ghi bảng khác). Ngoại lệ duy nhất: gắn SĐT vào đơn đã huỷ vẫn ghi `customerId`
 * nhưng KHÔNG chạm `updatedAt/updatedBy` (xem `OrderCustomerService.attach`), nên người huỷ giữ nguyên.
 */
function toDetail(row: OrderDetailRow): OrderDetail {
  const { updatedByUser, ...rest } = row;
  return { ...rest, cancelledByUser: row.status === OrderStatus.CANCELLED ? updatedByUser : null };
}

/** Kết quả tìm-hoặc-tạo khách tại quầy (bảng `customers`). */
export interface PosCustomer {
  id: string;
  isDeleted: boolean;
  status: RecordStatus;
  /** true = khách vừa được tạo trong câu lệnh này. */
  created: boolean;
}

/** Phần đầu đơn đủ để kiểm phạm vi, trạng thái và thu tiền — kèm số dòng có thuốc kê đơn. */
export interface OrderHead {
  id: string;
  code: string;
  branchId: string;
  channel: OrderChannel;
  status: OrderStatus;
  totalAmount: bigint;
  /** Giảm giá hiện tại — để nhật ký biết lần sửa đơn có đổi giảm giá không. */
  discountAmount: bigint;
  prescriptionCode: string | null;
  prescriberName: string | null;
  updatedAt: Date | null;
  /** Lúc thu tiền (đơn COMPLETED) — mốc tính hạn huỷ hoá đơn đã thu. */
  completedAt: Date | null;
  /** Bảng giá lúc tạo đơn (null + tên còn = bảng đã bị xoá) và người tạo — để kiểm lại bảng khi sửa dòng. */
  priceBookId: string | null;
  priceBookName: string | null;
  createdBy: string | null;
  lineCount: number;
  prescriptionLineCount: number;
  /** Khách mua gắn với đơn (null = khách lẻ) và số dòng thuốc kiểm soát — thuốc kiểm soát phải có khách (M1). */
  customerId: string | null;
  controlledLineCount: number;
  /** Người lập đơn (`staffId`, gán lúc tạo) và tên — để kiểm quyền xử lý đơn của người khác và ghi `onBehalfOf`. */
  staffId: string | null;
  staffName: string | null;
  /** Bản duyệt cảnh báo tương tác của dược sĩ (null = chưa duyệt) — kiểm lúc thu tiền. */
  interactionOverride: Prisma.JsonValue | null;
}

@Injectable()
export class OrderRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findPage(where: Prisma.OrderWhereInput, page: number, limit: number) {
    const fullWhere = { AND: [where, { isDeleted: false }] };
    const [hits, total] = await Promise.all([
      this.prisma.order.findMany({
        where: fullWhere,
        select: ORDER_LIST_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
        skip: (page - 1) * limit,
      }),
      this.prisma.order.count({ where: fullWhere }),
    ]);
    return { hits, total, page, totalPages: Math.ceil(total / limit), limit };
  }

  async findDetail(
    id: string,
    scopeWhere: Prisma.OrderWhereInput,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<OrderDetail | null> {
    const row = await client.order.findFirst({
      where: { AND: [{ id, isDeleted: false }, scopeWhere] },
      select: ORDER_DETAIL_SELECT,
    });
    return row ? toDetail(row) : null;
  }

  /** Hàng hoá của các dòng đơn (chưa xoá) — để kiểm tra tương tác thuốc lúc thu tiền. */
  findItemBuyers(
    id: string,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<{ productId: string; forWhom: string | null }[]> {
    return client.orderItem.findMany({
      where: { orderId: id, isDeleted: false },
      select: { productId: true, forWhom: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findHead(
    tx: Prisma.TransactionClient,
    id: string,
    scopeWhere: Prisma.OrderWhereInput,
  ): Promise<OrderHead | null> {
    const row = await tx.order.findFirst({
      where: { AND: [{ id, isDeleted: false }, scopeWhere] },
      select: {
        id: true,
        code: true,
        branchId: true,
        channel: true,
        status: true,
        totalAmount: true,
        discountAmount: true,
        prescriptionCode: true,
        prescriberName: true,
        updatedAt: true,
        completedAt: true,
        priceBookId: true,
        priceBookName: true,
        createdBy: true,
        customerId: true,
        staffId: true,
        interactionOverride: true,
        staff: { select: { fullName: true } },
        _count: { select: { items: { where: { isDeleted: false } } } },
      },
    });
    if (!row) return null;
    const [prescriptionLineCount, controlledLineCount] = await Promise.all([
      tx.orderItem.count({ where: { orderId: id, isDeleted: false, product: { requiresPrescription: true } } }),
      tx.orderItem.count({ where: { orderId: id, isDeleted: false, product: { isControlled: true } } }),
    ]);
    const { _count, staff, ...head } = row;
    return {
      ...head,
      staffName: staff?.fullName ?? null,
      lineCount: _count.items,
      prescriptionLineCount,
      controlledLineCount,
    };
  }

  findBranch(tx: Prisma.TransactionClient, id: string) {
    return tx.branch.findFirst({ where: { id, isDeleted: false }, select: { id: true, status: true } });
  }

  /**
   * Khách theo SĐT trong pool chung `customers` - chưa có thì tạo. Khách đã có thì trả nguyên bản ghi (không sinh mã,
   * không tiêu sequence, không đổi tên). Chưa có: sinh mã (bỏ qua mã đã bị chiếm) rồi MỘT câu `INSERT ... ON CONFLICT`:
   * hai quầy cùng nhập một SĐT mới cũng chỉ ra một khách (bên thua race nhận bản ghi của bên thắng, `created = false`).
   * `xmax = 0` chỉ đúng với dòng vừa INSERT. `id` sinh ở DB vì `@default(uuid())` của Prisma không áp cho SQL thô.
   */
  async upsertCustomerByPhone(
    tx: Prisma.TransactionClient,
    input: { phone: string; name: string; actorId: string },
  ): Promise<PosCustomer> {
    const existing = await tx.customer.findUnique({
      where: { phone: input.phone },
      select: { id: true, isDeleted: true, status: true },
    });
    if (existing) return { ...existing, created: false };

    const code = await nextCustomerCode(tx);
    const [row] = await tx.$queryRaw<PosCustomer[]>(Prisma.sql`
      INSERT INTO "customers" ("id", "code", "name", "phone", "createdBy")
      VALUES (gen_random_uuid(), ${code}, ${input.name}, ${input.phone}, ${input.actorId}::uuid)
      ON CONFLICT ("phone") DO UPDATE SET "phone" = EXCLUDED."phone"
      RETURNING "id", "isDeleted", "status"::text AS "status", (xmax = 0) AS "created"`);
    return row;
  }

  /** Đơn vị bán kèm sản phẩm — một câu lệnh cho cả đơn. Bản ghi đã xoá coi như không tồn tại (→ 1801). */
  findSellableUnits(tx: Prisma.TransactionClient, ids: readonly string[]): Promise<SellableUnit[]> {
    return tx.productUnit.findMany({
      where: { id: { in: [...ids] }, isDeleted: false, product: { isDeleted: false } },
      select: {
        id: true,
        conversionRate: true,
        salePrice: true,
        status: true,
        allowLooseSale: true,
        unit: { select: { name: true } },
        product: { select: { id: true, name: true, status: true, requiresPrescription: true, isControlled: true } },
      },
    });
  }

  createHeader(tx: Prisma.TransactionClient, data: Prisma.OrderUncheckedCreateInput) {
    return tx.order.create({ data, select: { id: true } });
  }

  createItems(tx: Prisma.TransactionClient, rows: Prisma.OrderItemCreateManyInput[]) {
    return tx.orderItem.createMany({ data: rows });
  }

  /** Xoá cứng dòng của đơn PENDING (phân bổ phải xoá trước) — chưa có chứng từ nào trỏ tới. */
  deleteItems(tx: Prisma.TransactionClient, orderId: string) {
    return tx.orderItem.deleteMany({ where: { orderId } });
  }

  /**
   * Chiếm đơn: cập nhật có điều kiện, khoá dòng `orders` tới hết transaction — mọi thao tác ghi khác trên cùng đơn phải xếp
   * hàng sau. 0 nghĩa là đơn vừa đổi trạng thái/bị sửa bởi request khác.
   */
  async claim(
    tx: Prisma.TransactionClient,
    id: string,
    condition: Prisma.OrderWhereInput,
    data: Prisma.OrderUncheckedUpdateManyInput,
  ): Promise<number> {
    const result = await tx.order.updateMany({ where: { AND: [{ id, isDeleted: false }, condition] }, data });
    return result.count;
  }

  createPayment(tx: Prisma.TransactionClient, data: Prisma.PaymentUncheckedCreateInput) {
    return tx.payment.create({ data, select: { id: true } });
  }

  /**
   * Khoá theo nhân viên rồi đếm đơn tại quầy đang chờ thu của họ. Khoá giữ tới hết transaction lập đơn, nên hai lần
   * lập đơn cùng lúc của một người chạy nối tiếp — không lọt quá trần.
   */
  async lockAndCountPendingPos(tx: Prisma.TransactionClient, staffId: string): Promise<number> {
    await lockAdvisoryKeys(tx, [`pos-pending:${staffId}`]);
    return tx.order.count({
      where: { staffId, isDeleted: false, channel: OrderChannel.POS, status: OrderStatus.PENDING },
    });
  }

  /** Đơn tại quầy PENDING được LẬP từ trước `cutoff` — hạn tính từ lúc lập đơn, sửa đơn không gia hạn. */
  findAbandonedPos(cutoff: Date, take: number) {
    return this.prisma.order.findMany({
      where: {
        isDeleted: false,
        channel: OrderChannel.POS,
        status: OrderStatus.PENDING,
        createdAt: { lt: cutoff },
      },
      select: { id: true, code: true, branchId: true, status: true },
      orderBy: { createdAt: 'asc' },
      take,
    });
  }
}
