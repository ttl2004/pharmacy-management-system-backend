import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import {
  BankTransaction,
  BankTransactionReason,
  BankTransactionStatus,
  OrderChannel,
  OrderStatus,
  PaymentAccount,
  PaymentKind,
  PaymentMethod,
  PaymentProvider,
  Prisma,
  TransactionStatus,
} from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { OrderService, ORDER_CHANGED_WHILE_PAYING } from '../../feature-sales/order/order.service';
import { extractOrderCodes, type IncomingBankTxn } from './provider-payload';

const ORDER_SELECT = { id: true, status: true, totalAmount: true } as const;
type OrderBrief = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

/**
 * Khớp một giao dịch tiền vào với đơn tại quầy (spec PHA-51 mục 6). Lưu `RECEIVED` trước, thu tiền sau: sập giữa
 * chừng thì lần gửi lại xử lý tiếp. Ném lỗi = trả 5xx để nhà cung cấp gửi lại.
 */
@Injectable()
export class BankTransactionProcessor {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrderService,
  ) {}

  async process(account: PaymentAccount, txn: IncomingBankTxn, requestId: string | null): Promise<void> {
    if (!txn.incoming) return;
    const record = await this.receive(account, txn);
    if (!record) return;
    const transactionCode = `${account.provider}-${txn.providerTxnId}`;

    // Phục hồi: đã thu bằng đúng giao dịch này nhưng chưa kịp đánh dấu.
    const paid = await this.paymentOf(transactionCode);
    if (paid) return this.match(record.id, paid.orderId);

    const expected = account.accountNumber.toUpperCase();
    if (!txn.accountNumbers.some((value) => value.toUpperCase() === expected)) {
      return this.unmatched(record.id, BankTransactionReason.ACCOUNT_MISMATCH);
    }
    const codes = extractOrderCodes(txn.content);
    if (!codes.length) return this.unmatched(record.id, BankTransactionReason.NO_ORDER_CODE);
    const found = await this.prisma.order.findMany({
      where: { code: { in: codes }, channel: OrderChannel.POS, isDeleted: false },
      select: ORDER_SELECT,
    });
    if (!found.length) return this.unmatched(record.id, BankTransactionReason.ORDER_NOT_FOUND);
    const order = found.find((item) => item.totalAmount === txn.amount);
    if (!order) return this.unmatched(record.id, BankTransactionReason.AMOUNT_MISMATCH, found[0].id);

    if (order.status !== OrderStatus.PENDING) return this.settlePaid(record.id, order, transactionCode);
    try {
      await this.orders.payPosFromBank(
        order.id,
        {
          method: PaymentMethod.BANK_TRANSFER,
          transactionCode,
          note: `Tự xác nhận qua ${account.provider} - ${account.bankCode} ${account.accountNumber}`,
        },
        txn.amount,
        requestId,
      );
    } catch (error) {
      if (!(error instanceof ErrorException)) throw error;
      // Lỗi tạm thời: giữ `RECEIVED`, trả 5xx (ErrorException sẽ ra 400) để nhà cung cấp gửi lại.
      if (error.message === ORDER_CHANGED_WHILE_PAYING) throw new ServiceUnavailableException(error.message);
      if (error.errorCode === ErrorCode.INVALID_DOCUMENT_STATE) {
        const current = await this.prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: ORDER_SELECT });
        if (current.status !== OrderStatus.PENDING) return this.settlePaid(record.id, current, transactionCode);
      }
      return this.unmatched(record.id, BankTransactionReason.PAY_FAILED, order.id, error.message);
    }
    return this.match(record.id, order.id);
  }

  /** Lưu giao dịch; trả null khi đã xử lý xong từ trước (gửi trùng). */
  private async receive(account: PaymentAccount, txn: IncomingBankTxn): Promise<BankTransaction | null> {
    const key = { accountId: account.id, providerTxnId: txn.providerTxnId };
    const existing = await this.prisma.bankTransaction.findUnique({ where: { accountId_providerTxnId: key } });
    if (existing) {
      const retry =
        existing.status === BankTransactionStatus.RECEIVED ||
        (existing.status === BankTransactionStatus.UNMATCHED && existing.reason === BankTransactionReason.PAY_FAILED);
      return retry ? existing : null;
    }
    return this.prisma.bankTransaction.create({
      data: {
        ...key,
        provider: account.provider as PaymentProvider,
        amount: txn.amount,
        content: txn.content.slice(0, 2000),
        accountNumber: (txn.accountNumbers[0] ?? '').slice(0, 50),
        transactedAt: txn.transactedAt,
        raw: txn.raw as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * Đơn đã thu: nếu thu bằng chuyển khoản đúng số tiền mà chưa gắn giao dịch nào (xác nhận tay ở POS hoặc thu ở màn
   * Hoá đơn bán) thì gắn, không thu lại. Lượt thu do webhook khác ghi thì không giành.
   */
  private async settlePaid(recordId: string, order: OrderBrief, transactionCode: string): Promise<void> {
    // Bản gửi trùng chạy song song vừa thu xong bằng chính giao dịch này.
    const own = await this.paymentOf(transactionCode);
    if (own) return this.match(recordId, own.orderId);
    if (order.status === OrderStatus.COMPLETED) {
      const manual = await this.prisma.payment.findFirst({
        where: {
          orderId: order.id,
          kind: PaymentKind.PAYMENT,
          method: PaymentMethod.BANK_TRANSFER,
          status: TransactionStatus.SUCCESS,
          amount: order.totalAmount,
          OR: [
            { transactionCode: null },
            { NOT: [{ transactionCode: { startsWith: 'SEPAY-' } }, { transactionCode: { startsWith: 'PAY2S-' } }] },
          ],
        },
        select: { id: true },
      });
      if (manual) return this.match(recordId, order.id);
    }
    return this.unmatched(recordId, BankTransactionReason.ORDER_NOT_PENDING, order.id);
  }

  private paymentOf(transactionCode: string) {
    return this.prisma.payment.findFirst({
      where: { method: PaymentMethod.BANK_TRANSFER, transactionCode },
      select: { orderId: true },
    });
  }

  private async match(recordId: string, orderId: string): Promise<void> {
    try {
      await this.prisma.bankTransaction.update({
        where: { id: recordId },
        data: {
          status: BankTransactionStatus.MATCHED,
          reason: null,
          reasonDetail: null,
          orderId,
          updatedAt: new Date(),
        },
      });
    } catch (error) {
      // Đơn đã gắn một giao dịch khác (partial unique): đây là khoản tiền thứ hai.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      await this.unmatched(recordId, BankTransactionReason.ORDER_NOT_PENDING, orderId);
    }
  }

  private async unmatched(
    recordId: string,
    reason: BankTransactionReason,
    orderId: string | null = null,
    detail: string | null = null,
  ): Promise<void> {
    // Không bao giờ ghi đè `MATCHED` (bản gửi trùng song song có thể đã khớp xong).
    await this.prisma.bankTransaction.updateMany({
      where: { id: recordId, status: { not: BankTransactionStatus.MATCHED } },
      data: {
        status: BankTransactionStatus.UNMATCHED,
        reason,
        reasonDetail: detail?.slice(0, 500) ?? null,
        orderId,
        updatedAt: new Date(),
      },
    });
  }
}
