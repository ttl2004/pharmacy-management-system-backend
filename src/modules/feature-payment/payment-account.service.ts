import { Injectable } from '@nestjs/common';
import { PaymentAccount, PaymentProvider, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import type { CreatePaymentAccountRequest, UpdatePaymentAccountRequest } from './dtos/payment-account.request';
import { auditSnapshot, toActiveAccountView, toAccountView } from './payment-account.view';
import { hashSecret } from './payment-secret';

/** Tài khoản nhận tiền dùng chung cả chuỗi. Luôn có đúng một tài khoản mặc định trong số đang bật. */
@Injectable()
export class PaymentAccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  async list() {
    const rows = await this.prisma.paymentAccount.findMany({
      where: { isDeleted: false },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toAccountView);
  }

  /** Cho màn bán hàng: chỉ tài khoản đang bật, mặc định đứng đầu, không có thông tin webhook. */
  async listActive() {
    const rows = await this.prisma.paymentAccount.findMany({
      where: { isDeleted: false, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return rows.map(toActiveAccountView);
  }

  async create(dto: CreatePaymentAccountRequest, actor: RequestActor) {
    const webhookSecretHash = this.secretHashFor(dto.provider, dto.webhookSecret, null);
    return this.write(async (tx) => {
      const created = await tx.paymentAccount.create({
        data: {
          bankCode: dto.bankCode.toUpperCase(),
          bankName: dto.bankName,
          accountNumber: dto.accountNumber,
          accountHolder: dto.accountHolder,
          provider: dto.provider,
          webhookSecretHash,
          isActive: dto.isActive ?? true,
          createdBy: actor.user.userId,
        },
      });
      await this.keepOneDefault(tx, dto.isDefault ? created.id : undefined);
      return this.recordAndRead(tx, actor, created.id, null);
    });
  }

  async update(id: string, dto: UpdatePaymentAccountRequest, actor: RequestActor) {
    return this.write(async (tx) => {
      const current = await this.mustFind(tx, id);
      const provider = dto.provider ?? current.provider;
      await tx.paymentAccount.update({
        where: { id },
        data: {
          bankCode: dto.bankCode?.toUpperCase(),
          bankName: dto.bankName,
          accountNumber: dto.accountNumber,
          accountHolder: dto.accountHolder,
          provider,
          webhookSecretHash: this.secretHashFor(provider, dto.webhookSecret, current),
          isActive: dto.isActive,
          isDefault: dto.isDefault === false ? false : undefined,
          updatedAt: new Date(),
          updatedBy: actor.user.userId,
        },
      });
      await this.keepOneDefault(tx, dto.isDefault ? id : undefined);
      return this.recordAndRead(tx, actor, id, current);
    });
  }

  /** Xoá mềm: giữ lịch sử giao dịch của tài khoản. */
  async remove(id: string, actor: RequestActor) {
    return this.write(async (tx) => {
      const current = await this.mustFind(tx, id);
      await tx.paymentAccount.update({
        where: { id },
        data: { isDeleted: true, isActive: false, isDefault: false, updatedAt: new Date(), updatedBy: actor.user.userId },
      });
      await this.keepOneDefault(tx);
      await this.record(tx, actor, current, auditSnapshot(current), null);
      return { id };
    });
  }

  /** `MANUAL` không có khoá; chọn hoặc đổi sang nhà cung cấp có webhook thì phải nhập khoá mới. */
  private secretHashFor(provider: PaymentProvider, secret: string | undefined, current: PaymentAccount | null) {
    if (provider === PaymentProvider.MANUAL) return null;
    if (secret) return hashSecret(secret);
    if (current?.provider === provider && current.webhookSecretHash) return current.webhookSecretHash;
    throw new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message: 'Nhập khoá webhook của nhà cung cấp' });
  }

  private async keepOneDefault(tx: Prisma.TransactionClient, preferredId?: string): Promise<void> {
    const rows = await tx.paymentAccount.findMany({
      where: { isDeleted: false },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, isActive: true, isDefault: true },
    });
    const active = rows.filter((row) => row.isActive);
    const chosen =
      active.find((row) => row.id === preferredId) ?? active.find((row) => row.isDefault) ?? active[0];
    await tx.paymentAccount.updateMany({
      where: { isDefault: true, ...(chosen ? { id: { not: chosen.id } } : {}) },
      data: { isDefault: false },
    });
    if (chosen && !chosen.isDefault) {
      await tx.paymentAccount.update({ where: { id: chosen.id }, data: { isDefault: true } });
    }
  }

  private async mustFind(tx: Prisma.TransactionClient, id: string): Promise<PaymentAccount> {
    const row = await tx.paymentAccount.findFirst({ where: { id, isDeleted: false } });
    if (!row) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Không tìm thấy tài khoản' });
    return row;
  }

  private async recordAndRead(
    tx: Prisma.TransactionClient,
    actor: RequestActor,
    id: string,
    before: PaymentAccount | null,
  ) {
    const row = await this.mustFind(tx, id);
    await this.record(tx, actor, row, before ? auditSnapshot(before) : null, auditSnapshot(row));
    return toAccountView(row);
  }

  private record(
    tx: Prisma.TransactionClient,
    actor: RequestActor,
    row: PaymentAccount,
    before: ReturnType<typeof auditSnapshot> | null,
    after: ReturnType<typeof auditSnapshot> | null,
  ) {
    return this.audit.record(tx, auditActorOf(actor), [
      {
        event: 'SYSTEM_SETTING.UPDATED',
        entityType: 'system_setting',
        entityId: row.id,
        entityLabel: `Tài khoản nhận tiền ${row.bankCode} ${row.accountNumber}`,
        branchIds: [],
        before,
        after,
      },
    ]);
  }

  private async write<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(work, { timeout: 15_000, maxWait: 10_000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ErrorException({ code: ErrorCode.DUPLICATE_CODE, message: 'Số tài khoản này đã được cấu hình' });
      }
      throw error;
    }
  }
}
