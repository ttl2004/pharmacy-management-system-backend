import { Injectable } from '@nestjs/common';
import { BankTransactionStatus, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import type { BankTransactionQuery } from './dtos/bank-transaction.request';

const SELECT = {
  id: true,
  provider: true,
  amount: true,
  content: true,
  accountNumber: true,
  transactedAt: true,
  status: true,
  reason: true,
  reasonDetail: true,
  resolvedAt: true,
  resolveNote: true,
  account: { select: { bankName: true, accountNumber: true } },
  order: { select: { id: true, code: true } },
} satisfies Prisma.BankTransactionSelect;

@Injectable()
export class BankTransactionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  async list({ status, page, limit }: BankTransactionQuery) {
    const where: Prisma.BankTransactionWhereInput = status ? { status } : {};
    const [rows, total] = await Promise.all([
      this.prisma.bankTransaction.findMany({
        where,
        select: SELECT,
        orderBy: [{ transactedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.bankTransaction.count({ where }),
    ]);
    const hits = rows.map((row) => ({ ...row, amount: Number(row.amount) }));
    return { hits, total, page, totalPages: Math.ceil(total / limit), limit };
  }

  /** Đánh dấu đã xử lý tay một giao dịch chưa khớp / còn dở. */
  async resolve(id: string, note: string | undefined, actor: RequestActor) {
    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const updated = await tx.bankTransaction.updateMany({
        where: { id, status: { in: [BankTransactionStatus.UNMATCHED, BankTransactionStatus.RECEIVED] } },
        data: {
          status: BankTransactionStatus.RESOLVED,
          resolvedAt: now,
          resolvedBy: actor.user.userId,
          resolveNote: note ?? null,
          updatedAt: now,
        },
      });
      if (!updated.count) {
        throw new ErrorException({
          code: ErrorCode.RECORD_NOT_FOUND,
          message: 'Không có giao dịch chưa xử lý với mã này',
        });
      }
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'SYSTEM_SETTING.UPDATED',
          entityType: 'system_setting',
          entityId: id,
          entityLabel: 'Giao dịch ngân hàng chưa khớp',
          branchIds: [],
          before: null,
          after: { status: BankTransactionStatus.RESOLVED, note: note ?? null },
        },
      ]);
    });
    return { id };
  }
}
