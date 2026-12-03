import { Injectable, Logger } from '@nestjs/common';
import {
  OrderChannel,
  OrderStatus,
  PaymentStatus,
  Prisma,
  RecordStatus,
  StockRefType,
  TransactionStatus,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { addDaysToDateOnly, vietnamDayStartUtc } from 'src/common/utils/date-only.util';
import { escapeLike } from 'src/common/utils/like-pattern.util';
import { maskPhone } from 'src/common/utils/mask.util';
import { normalizePhoneSearch } from 'src/common/utils/phone.util';
import { resolveBranchScope, scopedBranchFilter } from 'src/modules/feature-auth/permission/branch-scope';
import { permissionError } from 'src/modules/feature-auth/permission/permission.error';
import { PermissionService } from 'src/modules/feature-auth/permission/permission.service';
import { AuthRole } from 'src/common/types/common.enum';
import { DocumentCodeService } from 'src/modules/feature-inventory/core/document-code.service';
import { branchWhere, resolveWriteBranch } from 'src/modules/feature-inventory/core/inventory-scope';
import { InventoryTransactions, InventoryTxContext } from 'src/modules/feature-inventory/core/inventory-transactions';
import { badRequest, inventoryError, invalidReference } from 'src/modules/feature-inventory/core/inventory.error';
import { ApplicableBook, PriceBookService } from 'src/modules/feature-catalog/price-book/price-book.service';
import { AuditActor, auditActorOf, jobActor, systemActor } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import type { AuditEntry, AuditJson } from 'src/providers/audit-log/audit-log.types';
import { buildOrderLines, deletedPriceBookError, OrderLine, orderTotals, toBookPricing } from '../core/order-lines';
import { OrderStockService } from '../core/order-stock.service';
import {
  EXPIRY_BATCH_SIZE,
  MAX_PENDING_POS_PER_STAFF,
  POS_ABANDON_MINUTES,
  SALES_AUDIT_ENTITY,
} from '../core/sales.constants';
import { HANDLE_OTHERS_PERMISSION, isOwnOrder, onBehalfOfMetadata } from '../core/order-ownership';
import { orderErrors } from '../core/sales.error';
import {
  CancelOrderRequest,
  CreatePosOrderRequest,
  OrderQuery,
  PayOrderRequest,
  PrescriptionRequest,
  ReplaceOrderItemsRequest,
} from './dtos/order.request';
import { SalesRollupRepository } from '../../feature-report/sales-rollup.repository';
import { OrderDetail, OrderHead, OrderRepository, PosCustomer } from './repositories/order.repository';
import { assertCanDeclareHealth, saveOrderHealthRecords } from './order-health-records';
import { resolvePosCustomer } from './order-pos-customer';
import { linkCustomerToBranch } from 'src/modules/feature-customer/core/customer-branch-link';
import { CUSTOMER_AUDIT_ENTITY } from 'src/modules/feature-customer/core/customer.constants';
import { DqgDocumentGuard } from 'src/providers/dqg-document-guard/dqg-document-guard.service';
import { SaleSafetyGate } from '../../feature-safety/sale-safety.gate';
import type { CartBuyerLine } from '../../feature-safety/buyer-groups';
import type { StoredInteractionApproval } from '../../feature-safety/safety.types';

/** Trạng thái huỷ được theo kênh. Online để tương lai (huỷ trước SHIPPING) — hiện chưa có đơn online nào. */
const CANCELLABLE: Record<OrderChannel, readonly OrderStatus[]> = {
  [OrderChannel.POS]: [OrderStatus.PENDING],
  [OrderChannel.ONLINE]: [],
};

const ABANDONED_REASON = `Tự huỷ: đơn tại quầy chưa thu sau ${POS_ABANDON_MINUTES} phút kể từ lúc lập`;

/** Lỗi tạm thời khi thu: webhook ngân hàng gặp câu này thì để nhà cung cấp gửi lại. */
export const ORDER_CHANGED_WHILE_PAYING = 'Đơn vừa được sửa trong lúc thu tiền, vui lòng thử lại';

/**
 * Cột đơn thuốc từ DTO; không gửi object thì `{}` để giữ nguyên giá trị cũ khi sửa đơn. Có object thì ghi đè mọi cột
 * đơn thuốc (mọi trường đều tuỳ chọn, thiếu = xoá).
 */
function prescriptionData(prescription: PrescriptionRequest | undefined) {
  if (!prescription) return {};
  return {
    prescriptionCode: prescription.code ?? null,
    prescriberName: prescription.prescriberName ?? null,
    prescriptionImageUrl: prescription.imageUrl ?? null,
    prescribedAt: prescription.prescribedAt ? new Date(`${prescription.prescribedAt}T00:00:00.000Z`) : null,
    prescriptionFacility: prescription.facility ?? null,
    prescriptionDiagnosis: prescription.diagnosis ?? null,
  };
}

/**
 * Phần chung của mọi dòng nhật ký đơn: nhãn + từ khoá = mã đơn (D8), phạm vi = chi nhánh đơn. Không bao giờ đưa tên
 * hay SĐT khách vào nhãn/từ khoá.
 */
export function orderAudit(order: { id: string; code: string; branchId: string }) {
  return {
    entityType: SALES_AUDIT_ENTITY.ORDER,
    entityId: order.id,
    entityLabel: order.code,
    branchIds: [order.branchId],
    searchTerms: [order.code],
  };
}

/** Dòng nhật ký khi đơn có dược sĩ duyệt cảnh báo tương tác: lý do duyệt là `reason` của dòng nhật ký. */
function overrideEntries(
  order: { id: string; code: string; branchId: string },
  approval: Prisma.InputJsonValue | null,
): AuditEntry[] {
  if (!approval) return [];
  const value = approval as unknown as StoredInteractionApproval;
  return [
    {
      event: 'ORDER.INTERACTION_OVERRIDE',
      ...orderAudit(order),
      reason: value.reason,
      after: {
        warningIds: value.warningIds,
        warningSummaries: value.warningSummaries,
        items: value.items.map((item) => ({ ...item })),
        manual: value.manual,
        approvedBy: { userId: value.byUserId, fullName: value.byUserName },
      },
    },
  ];
}

/** Hai danh sách dòng có cùng tập (hàng hoá, "Mua cho"), không xét thứ tự, trùng lặp. */
function sameBuyerLines(a: CartBuyerLine[], b: CartBuyerLine[]): boolean {
  const keys = (lines: CartBuyerLine[]) => new Set(lines.map((line) => `${line.productId}|${line.forWhom ?? ''}`));
  const left = keys(a);
  const right = keys(b);
  return left.size === right.size && [...left].every((key) => right.has(key));
}

function controlledNeedsCustomer() {
  return badRequest('Đơn có thuốc kiểm soát đặc biệt phải nhập SĐT khách mua');
}

function isDuplicateTransactionCode(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Đơn hàng phía nhân viên — bán tại quầy: lập (giữ hàng ngay) → sửa khi PENDING → thu tiền một lần (trừ kho, COMPLETED)
 * hoặc huỷ (nhả hàng). Mọi thao tác ghi chiếm đơn bằng cập nhật có điều kiện trước khi đụng kho, nên bấm đúp hay hai quầy
 * cùng thao tác một đơn đều chỉ một request thắng (1701 cho request còn lại).
 */
@Injectable()
export class OrderService {
  private readonly logger = new Logger(OrderService.name);

  constructor(
    private readonly orders: OrderRepository,
    private readonly transactions: InventoryTransactions,
    private readonly stock: OrderStockService,
    private readonly codes: DocumentCodeService,
    private readonly audit: AuditLogService,
    private readonly priceBooks: PriceBookService,
    private readonly rollup: SalesRollupRepository,
    private readonly permissions: PermissionService,
    private readonly safety: SaleSafetyGate,
    private readonly dqgGuard: DqgDocumentGuard,
  ) {}

  async list(query: OrderQuery, actor: RequestActor) {
    const scope = resolveBranchScope(actor.user);
    const branchId = scopedBranchFilter(scope, query.branchId);
    const conditions: Prisma.OrderWhereInput[] = [];
    if (branchId) conditions.push({ branchId });
    if (query.channel) conditions.push({ channel: query.channel });
    if (query.status) conditions.push({ status: query.status });
    // Đơn CHỜ THU tại quầy là việc của người lập: không có `order:handle-others` thì chỉ thấy đơn chờ của chính mình.
    // Chỉ giới hạn đơn POS đang PENDING — hoá đơn đã thu/đã huỷ vẫn tra cứu được (phạm vi chi nhánh áp như cũ).
    if (!(await this.canHandleOthers(actor))) {
      conditions.push({
        OR: [
          { status: { not: OrderStatus.PENDING } },
          { channel: { not: OrderChannel.POS } },
          { staffId: actor.user.userId },
        ],
      });
    }
    if (query.fromDate) conditions.push({ createdAt: { gte: vietnamDayStartUtc(query.fromDate) } });
    if (query.toDate) conditions.push({ createdAt: { lt: vietnamDayStartUtc(addDaysToDateOnly(query.toDate, 1)) } });
    if (query.search?.trim()) {
      const keyword = escapeLike(normalizePhoneSearch(query.search.trim()));
      conditions.push({
        OR: [
          { code: { contains: keyword, mode: 'insensitive' } },
          { customer: { phone: { contains: keyword } } },
        ],
      });
    }
    const page = await this.orders.findPage({ AND: conditions }, query.page, query.limit);
    return { ...page, hits: await this.dqgGuard.withFlags(StockRefType.ORDER, page.hits) };
  }

  async getDetail(id: string, actor: RequestActor) {
    const order = await this.orders.findDetail(id, branchWhere(resolveBranchScope(actor.user)));
    if (!order) throw orderErrors.notFound();
    return this.dqgGuard.withFlag(StockRefType.ORDER, order);
  }

  /** Lập đơn tại quầy (S1, S2, S9, S10): PENDING, giữ hàng FEFO ngay. Thiếu hàng → 1700 và không có đơn nào được tạo. */
  async createPos(dto: CreatePosOrderRequest, actor: RequestActor): Promise<OrderDetail> {
    const branchId = resolveWriteBranch(resolveBranchScope(actor.user), dto.branchId);
    const actorId = actor.user.userId;
    const healthRecords = dto.healthRecords ?? [];
    // Khai bệnh sử kèm đơn cần quyền riêng - kiểm trước khi mở transaction.
    if (healthRecords.length > 0) await assertCanDeclareHealth(this.permissions, actor);

    return this.transactions.run(async (ctx) => {
      const { tx } = ctx;
      await this.assertBranchActive(tx, branchId);
      // L12: trần đơn chờ thu mỗi nhân viên — chặn giữ hết hàng bằng đơn chờ.
      const pending = await this.orders.lockAndCountPendingPos(tx, actorId);
      if (pending >= MAX_PENDING_POS_PER_STAFF) {
        throw badRequest(
          `Bạn đang có ${pending} đơn chờ thu (tối đa ${MAX_PENDING_POS_PER_STAFF}) — thu tiền hoặc huỷ bớt đơn trước khi lập đơn mới`,
        );
      }
      const customer = dto.customerPhone
        ? await this.posCustomerOf(tx, dto.customerPhone, dto.customerName, actorId)
        : null;
      // Chi nhánh thấy khách kể từ lúc lập đơn (kể cả đơn sau này bị huỷ) - cùng transaction với đơn.
      if (customer) await linkCustomerToBranch(tx, customer.id, branchId);
      // Bảng giá không dùng được (hết hạn, sai chi nhánh/người bán...) -> 1802, KHÔNG im lặng về giá chung.
      const book = dto.priceBookId ? await this.priceBooks.getUsableBook(dto.priceBookId, branchId, actorId) : null;
      const lines = buildOrderLines(
        dto.items,
        await this.orders.findSellableUnits(tx, this.unitIdsOf(dto)),
        book ? toBookPricing(book) : undefined,
      );
      const totals = orderTotals(lines);
      // Thuốc kiểm soát đặc biệt: phải biết người mua (như mock — chặn khách lẻ).
      if (!customer && lines.some((line) => line.isControlled)) throw controlledNeedsCustomer();
      // Phiếu duyệt của dược sĩ (nếu có) phải khớp đúng người bán và chi nhánh.
      const approval = this.safety.approvalForOrder(dto.interactionApprovalTokens, {
        actorId,
        branchId,
        productIds: lines.map((line) => line.productId),
      });

      const code = await this.codes.next(tx, 'ORDER');
      const { id } = await this.orders.createHeader(tx, {
        code,
        branchId,
        customerId: customer?.id ?? null,
        staffId: actorId,
        channel: OrderChannel.POS,
        priceBookId: book?.id ?? null,
        priceBookName: book?.name ?? null,
        subtotalAmount: totals.subtotalAmount,
        discountAmount: totals.discountAmount,
        totalAmount: totals.totalAmount,
        ...prescriptionData(dto.prescription),
        ...(approval ? { interactionOverride: approval } : {}),
        note: dto.note ?? null,
        createdBy: actorId,
      });
      await this.saveLines(ctx, { orderId: id, branchId, actorId }, lines);
      // Bệnh sử khai kèm đơn: cùng transaction, đồng ý + bản ghi + nhật ký cùng thành công hoặc cùng rollback.
      const healthEntries =
        healthRecords.length > 0
          ? await saveOrderHealthRecords(tx, {
              orderId: id,
              branchId,
              customerId: customer?.id ?? null,
              records: healthRecords,
              consent: dto.healthConsent,
              actor,
            })
          : [];

      const order = { id, code, branchId };
      const entries: AuditEntry[] = [
        {
          event: 'ORDER.CREATED',
          ...orderAudit(order),
          amount: totals.totalAmount,
          after: {
            code,
            channel: OrderChannel.POS,
            customerId: customer?.id ?? null,
            priceBookId: book?.id ?? null,
            lines: lines.length,
            subtotalAmount: totals.subtotalAmount.toString(),
            discountAmount: totals.discountAmount.toString(),
            totalAmount: totals.totalAmount.toString(),
          },
        },
      ];
      entries.push(...overrideEntries(order, approval), ...healthEntries);
      // Hồ sơ khách do hệ thống tạo cũng phải có dấu vết: ai tạo, ở quầy nào. SĐT che, không ghi tên (PII).
      if (customer?.created) {
        entries.push({
          event: 'CUSTOMER.CREATED',
          entityType: CUSTOMER_AUDIT_ENTITY.CUSTOMER,
          entityId: customer.id,
          branchIds: [branchId],
          searchTerms: [code],
          after: { phoneNumber: maskPhone(dto.customerPhone), source: 'POS' },
          metadata: { orderId: id, orderCode: code },
        });
      }
      await this.audit.record(tx, auditActorOf(actor), entries);
      return this.mustFind(tx, id);
    });
  }

  /** Sửa đơn tại quầy (S3): thay toàn bộ dòng — nhả phần giữ cũ, chọn lô lại cho danh sách mới. */
  async replacePosItems(id: string, dto: ReplaceOrderItemsRequest, actor: RequestActor): Promise<OrderDetail> {
    const scope = resolveBranchScope(actor.user);
    const actorId = actor.user.userId;
    const now = new Date();

    return this.transactions.run(async (ctx) => {
      const { tx } = ctx;
      const head = await this.loadEditablePos(tx, id, branchWhere(scope));
      await this.assertCanHandle(head, actor);
      // D10: đơn đã gắn bảng thì kiểm lại bảng (theo người tạo + chi nhánh đơn); lỗi -> 1802, giữ nguyên bảng của đơn.
      let book: ApplicableBook | null = null;
      if (head.priceBookId) {
        book = await this.priceBooks.getUsableBook(head.priceBookId, head.branchId, head.createdBy ?? actorId);
      } else if (head.priceBookName) {
        throw deletedPriceBookError(head.priceBookName);
      }
      const lines = buildOrderLines(
        dto.items,
        await this.orders.findSellableUnits(tx, this.unitIdsOf(dto)),
        book ? toBookPricing(book) : undefined,
      );
      const totals = orderTotals(lines);
      // M1: sửa đơn khách lẻ thành đơn có thuốc kiểm soát cũng phải bị chặn như lúc lập đơn.
      if (!head.customerId && lines.some((line) => line.isControlled)) throw controlledNeedsCustomer();
      // Bản duyệt dựng lại từ phiếu gửi kèm: không gửi → xoá (thu tiền sẽ đòi duyệt lại nếu còn cảnh báo).
      const approval = this.safety.approvalForOrder(dto.interactionApprovalTokens, {
        actorId,
        branchId: head.branchId,
        productIds: lines.map((line) => line.productId),
      });

      // Chiếm trước khi đụng kho: request thu tiền/huỷ cùng lúc phải chờ, rồi thấy đơn đã đổi.
      const claimed = await this.orders.claim(
        tx,
        id,
        { status: OrderStatus.PENDING, channel: OrderChannel.POS },
        {
          subtotalAmount: totals.subtotalAmount,
          discountAmount: totals.discountAmount,
          totalAmount: totals.totalAmount,
          ...prescriptionData(dto.prescription),
          interactionOverride: approval ?? Prisma.DbNull,
          updatedAt: now,
          updatedBy: actorId,
        },
      );
      if (!claimed) throw orderErrors.wrongState();

      // B1: khoá MỘT lần hợp lô cũ + lô mới theo id trước khi nhả/giữ — hai lần khoá riêng đảo thứ tự giữa các quầy.
      const locked = await this.stock.lockForReplace(ctx, id, head.branchId, [
        ...new Set(lines.map((line) => line.productId)),
      ]);
      await this.stock.discard(ctx, id, actorId, locked);
      await this.orders.deleteItems(tx, id);
      await this.saveLines(ctx, { orderId: id, branchId: head.branchId, actorId }, lines);

      const entries: AuditEntry[] = [
        {
          event: 'ORDER.ITEMS_REPLACED',
          ...orderAudit(head),
          ...onBehalfOfMetadata(head, actorId),
          amount: totals.totalAmount,
          before: {
            lines: head.lineCount,
            discountAmount: head.discountAmount.toString(),
            totalAmount: head.totalAmount.toString(),
          },
          after: {
            lines: lines.length,
            discountAmount: totals.discountAmount.toString(),
            totalAmount: totals.totalAmount.toString(),
          },
        },
      ];
      entries.push(...overrideEntries(head, approval));
      await this.audit.record(tx, auditActorOf(actor), entries);
      return this.mustFind(tx, id);
    });
  }

  /** Thu tiền một lần (S4–S6): ghi thanh toán đủ tổng, trừ kho từ phần đã giữ, đơn COMPLETED. */
  async payPos(id: string, dto: PayOrderRequest, actor: RequestActor): Promise<OrderDetail> {
    const actorId = actor.user.userId;
    return this.completePayment(id, dto, {
      scopeWhere: branchWhere(resolveBranchScope(actor.user)),
      actorIdOf: () => actorId,
      authorize: (head) => this.assertCanHandle(head, actor),
      audit: auditActorOf(actor),
    });
  }

  /**
   * Thu tiền do webhook ngân hàng (PHA-51): cùng luật với `payPos`, không có người thao tác. Cột trỏ tới `users` ghi
   * người lập đơn; nhật ký ghi tác nhân hệ thống. `expectedAmount` = số tiền đã nhận, tổng đơn đổi giữa chừng thì thôi.
   */
  async payPosFromBank(
    id: string,
    dto: PayOrderRequest,
    expectedAmount: bigint,
    requestId: string | null,
  ): Promise<OrderDetail> {
    return this.completePayment(id, dto, {
      scopeWhere: {},
      actorIdOf: (head) => (head.createdBy ?? head.staffId) as string,
      authorize: async () => {},
      audit: { ...systemActor(), requestId },
      expectedAmount,
    });
  }

  private async completePayment(
    id: string,
    dto: PayOrderRequest,
    payer: {
      scopeWhere: Prisma.OrderWhereInput;
      actorIdOf: (head: OrderHead) => string;
      authorize: (head: OrderHead) => Promise<void>;
      audit: AuditActor;
      expectedAmount?: bigint;
    },
  ): Promise<OrderDetail> {
    const now = new Date();
    // Tra tương tác TRƯỚC transaction: không giữ khoá DB trong lúc chờ câu tra cứu.
    const precheck = await this.safety.precheck(await this.orders.findItemBuyers(id));

    try {
      return await this.transactions.run(async (ctx) => {
        const { tx } = ctx;
        // Kiểm phạm vi/kênh/trạng thái để báo lỗi rõ ràng; số liệu ghi sổ đọc lại sau khi chiếm.
        const preHead = await this.loadEditablePos(tx, id, payer.scopeWhere);
        await payer.authorize(preHead);
        const actorId = payer.actorIdOf(preHead);
        const claimed = await this.orders.claim(
          tx,
          id,
          { status: OrderStatus.PENDING, channel: OrderChannel.POS },
          {
            status: OrderStatus.COMPLETED,
            paymentStatus: PaymentStatus.PAID,
            completedAt: now,
            updatedAt: now,
            updatedBy: actorId,
          },
        );
        if (!claimed) throw orderErrors.wrongState();
        // Đọc lại SAU khi chiếm: bản đọc trước có thể cũ nếu một request sửa đơn vừa commit ngay trước lúc ta chiếm.
        const head = await this.mustHead(tx, id);
        // Giỏ phải đúng như lúc kiểm tra tương tác; rồi mọi cảnh báo nghiêm trọng phải đã được dược sĩ duyệt (1804).
        const amountChanged = payer.expectedAmount !== undefined && head.totalAmount !== payer.expectedAmount;
        if (amountChanged || !sameBuyerLines(await this.orders.findItemBuyers(id, tx), precheck.lines)) {
          throw badRequest(ORDER_CHANGED_WHILE_PAYING);
        }
        this.safety.assertPayAllowed(precheck, head.interactionOverride);
        // M1: chốt chặn cuối — đơn khách lẻ không được thu tiền nếu có thuốc kiểm soát (dữ liệu cũ, đường sửa khác).
        if (head.controlledLineCount > 0 && !head.customerId) throw controlledNeedsCustomer();

        // Đơn 0đ (giảm giá hết): không có lượt thu nào — CHECK `payments_amount_positive_chk`.
        if (head.totalAmount > 0n) {
          await this.orders.createPayment(tx, {
            orderId: id,
            method: dto.method,
            amount: head.totalAmount,
            status: TransactionStatus.SUCCESS,
            transactionCode: dto.transactionCode ?? null,
            paidAt: now,
            updatedAt: now,
            note: dto.note ?? null,
            createdBy: actorId,
          });
        }
        await this.stock.consume(ctx, id, actorId);
        // Cuối cùng, để dòng tổng hợp theo (chi nhánh, ngày) bị khoá càng ngắn càng tốt tới lúc commit.
        await this.rollup.applyOrder(tx, id, 1, head.totalAmount);

        await this.audit.record(tx, payer.audit, [
          {
            event: 'ORDER.PAID',
            ...orderAudit(head),
            ...onBehalfOfMetadata(head, actorId),
            amount: head.totalAmount,
            before: { status: OrderStatus.PENDING },
            after: { status: OrderStatus.COMPLETED, paymentStatus: PaymentStatus.PAID, method: dto.method },
          },
        ]);
        return this.mustFind(tx, id);
      });
    } catch (error) {
      // Unique (method, transactionCode): transaction đã hỏng nên chỉ bắt được ở ngoài `run`.
      if (isDuplicateTransactionCode(error)) {
        throw new ErrorException({ code: ErrorCode.DUPLICATE_CODE, message: 'Mã giao dịch này đã được ghi nhận' });
      }
      throw error;
    }
  }

  /** Huỷ (S7): chỉ đơn tại quầy PENDING; nhả toàn bộ phần đang giữ, không ghi sổ kho. */
  async cancel(id: string, dto: CancelOrderRequest, actor: RequestActor): Promise<OrderDetail> {
    const scope = resolveBranchScope(actor.user);
    const auditActor = auditActorOf(actor);

    return this.transactions.run(async (ctx) => {
      const head = await this.orders.findHead(ctx.tx, id, branchWhere(scope));
      if (!head) throw orderErrors.notFound();
      if (!CANCELLABLE[head.channel].includes(head.status)) throw orderErrors.wrongState(head.status);
      await this.assertCanHandle(head, actor);
      await this.cancelInTx(
        ctx,
        head,
        { status: head.status },
        dto.reason,
        auditActor,
        'ORDER.CANCELLED',
        onBehalfOfMetadata(head, auditActor.userId),
      );
      return this.mustFind(ctx.tx, id);
    });
  }

  /**
   * Job tự huỷ (S8): đơn PENDING quá hạn tính từ lúc LẬP đơn (sửa đơn không gia hạn). Mỗi đơn một transaction riêng — một
   * đơn lỗi không chặn các đơn khác. Điều kiện chiếm lặp lại `createdAt < cutoff` thay vì `updatedAt`: sửa đơn commit trước
   * không chặn việc huỷ, còn thu tiền/huỷ tay commit trước thì đơn không còn PENDING → chiếm trả 0 → bỏ qua.
   */
  async expireAbandonedPos(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - POS_ABANDON_MINUTES * 60_000);
    const candidates = await this.orders.findAbandonedPos(cutoff, EXPIRY_BATCH_SIZE);
    let cancelled = 0;
    for (const order of candidates) {
      try {
        await this.transactions.run((ctx) =>
          this.cancelInTx(
            ctx,
            order,
            { status: OrderStatus.PENDING, channel: OrderChannel.POS, createdAt: { lt: cutoff } },
            ABANDONED_REASON,
            jobActor(),
            'ORDER.AUTO_EXPIRED',
          ),
        );
        cancelled++;
      } catch (error) {
        // Đơn vừa được sửa/huỷ bởi người khác — đúng ý đồ, không phải lỗi.
        if (error instanceof ErrorException && error.errorCode === ErrorCode.INVALID_DOCUMENT_STATE) continue;
        this.logger.error(`Tự huỷ đơn ${order.id} thất bại`, error as Error);
      }
    }
    return cancelled;
  }

  private async cancelInTx(
    ctx: InventoryTxContext,
    order: Pick<OrderHead, 'id' | 'code' | 'branchId' | 'status'>,
    condition: Prisma.OrderWhereInput,
    reason: string,
    actor: AuditActor,
    event: 'ORDER.CANCELLED' | 'ORDER.AUTO_EXPIRED',
    extra: { metadata?: { [key: string]: AuditJson } } = {},
  ): Promise<void> {
    const actorId = actor.userId;
    const now = new Date();
    const claimed = await this.orders.claim(ctx.tx, order.id, condition, {
      status: OrderStatus.CANCELLED,
      cancelReason: reason,
      cancelledAt: now,
      updatedAt: now,
      updatedBy: actorId,
    });
    if (!claimed) throw orderErrors.wrongState();
    await this.stock.release(ctx, order.id, actorId);
    await this.audit.record(ctx.tx, actor, [
      {
        event,
        ...orderAudit(order),
        ...extra,
        before: { status: order.status },
        after: { status: OrderStatus.CANCELLED },
        reason,
      },
    ]);
  }

  /** Ghi dòng đơn rồi giữ hàng. Id dòng sinh ở đây để nối phân bổ lô về đúng dòng mà không phải đọc lại. */
  private async saveLines(
    ctx: InventoryTxContext,
    target: { orderId: string; branchId: string; actorId: string },
    lines: readonly OrderLine[],
  ): Promise<void> {
    const rows = lines.map((line) => ({
      id: randomUUID(),
      orderId: target.orderId,
      productId: line.productId,
      productUnitId: line.productUnitId,
      productName: line.productName,
      unitName: line.unitName,
      conversionRate: line.conversionRate,
      quantity: line.quantity,
      baseQuantity: line.baseQuantity,
      unitPrice: line.unitPrice,
      totalPrice: line.totalPrice,
      forWhom: line.forWhom,
      createdBy: target.actorId,
    }));
    await this.orders.createItems(ctx.tx, rows);
    await this.stock.reserve(ctx, {
      orderId: target.orderId,
      branchId: target.branchId,
      actorId: target.actorId,
      items: rows.map((row) => ({ orderItemId: row.id, productId: row.productId, baseQuantity: row.baseQuantity })),
    });
  }

  /** Đơn sửa/thu tiền được: trong phạm vi, kênh POS, đang PENDING. Thông báo nói rõ vì sao không được. */
  private async loadEditablePos(
    tx: Prisma.TransactionClient,
    id: string,
    scopeWhere: Prisma.OrderWhereInput,
  ): Promise<OrderHead> {
    const head = await this.orders.findHead(tx, id, scopeWhere);
    if (!head) throw orderErrors.notFound();
    if (head.channel !== OrderChannel.POS) {
      throw inventoryError(ErrorCode.INVALID_DOCUMENT_STATE, 'đơn online không sửa được — huỷ rồi đặt đơn mới');
    }
    if (head.status !== OrderStatus.PENDING) throw orderErrors.wrongState(head.status);
    return head;
  }

  /** Có quyền xử lý đơn của người khác? SUPER_ADMIN luôn có; vai trò khác tra quyền (có cache). */
  private async canHandleOthers(actor: RequestActor): Promise<boolean> {
    if (actor.user.role === AuthRole.SUPER_ADMIN) return true;
    return (await this.permissions.getGrantedCodes(actor.user.role)).has(HANDLE_OTHERS_PERMISSION);
  }

  /** Sửa/thu/huỷ đơn chờ thu của nhân viên khác chỉ quản lý — kiểm TRƯỚC khi chiếm đơn hay đụng kho. */
  private async assertCanHandle(head: OrderHead, actor: RequestActor): Promise<void> {
    if (isOwnOrder(head, actor.user.userId) || (await this.canHandleOthers(actor))) return;
    throw permissionError(ErrorCode.PERMISSION_DENIED, 'Chỉ quản lý được xử lý đơn chờ của nhân viên khác');
  }

  private async mustHead(tx: Prisma.TransactionClient, id: string): Promise<OrderHead> {
    const head = await this.orders.findHead(tx, id, {});
    if (!head) throw orderErrors.notFound();
    return head;
  }

  private async mustFind(tx: Prisma.TransactionClient, id: string): Promise<OrderDetail> {
    const order = await this.orders.findDetail(id, {}, tx);
    if (!order) throw orderErrors.notFound();
    return order;
  }

  private async assertBranchActive(tx: Prisma.TransactionClient, branchId: string): Promise<void> {
    const branch = await this.orders.findBranch(tx, branchId);
    if (!branch) throw invalidReference('chi nhánh không tồn tại');
    if (branch.status !== RecordStatus.ACTIVE) throw inventoryError(ErrorCode.BRANCH_INACTIVE);
  }

  /**
   * Người mua tại quầy (S9): tìm khách theo SĐT trong pool chung, chưa có thì hệ thống tạo. Khách đã ngừng hoạt động
   * hoặc đã bị xoá mềm thì không bán được (1602). SĐT trùng nhân viên không còn là vấn đề: `customers` tách khỏi `users`.
   */
  private async posCustomerOf(
    tx: Prisma.TransactionClient,
    phone: string,
    name: string | undefined,
    actorId: string,
  ): Promise<PosCustomer> {
    return resolvePosCustomer(this.orders, tx, { phone, name, actorId });
  }

  private unitIdsOf(dto: { items: { productUnitId: string }[] }): string[] {
    return dto.items.map((item) => item.productUnitId);
  }
}
