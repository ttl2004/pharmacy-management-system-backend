import { Injectable, Logger } from '@nestjs/common';
import { DqgSubmission, DqgSubmissionKind, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { CsdlDuocHttpError } from 'src/providers/csdl-duoc/csdl-duoc-http.client';
import {
  CsdlDuocStatusResult,
  CsdlDuocSubmitResult,
  CsdlDuocTransactionClient,
  CsdlDuocTransactionType,
} from 'src/providers/csdl-duoc/csdl-duoc-transaction.client';
import { DqgAccountService } from 'src/providers/csdl-duoc/dqg-account.service';
import { DqgPayload, hashPayload, OPENING_SLOT, toVietnamDateTime } from './dqg-payload.builder';
import { DqgProducerService } from './dqg-producer.service';

const SEND_BATCH = 20;
const POLL_BATCH = 50;
/** Lỗi tạm thời: thử tối đa 8 lần (backoff 30 s × 2^n, trần 30 phút) rồi ERROR. */
const MAX_ATTEMPTS = 8;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 30 * 60_000;
/** Phiếu SENDING quá lâu (process chết giữa chừng) được nhặt lại. */
const STALE_SENDING_MINUTES = 15;
/** Phiếu chưa đủ điều kiện gửi (chờ tồn đầu, mất kết nối…): hẹn lại để không nghẽn LIMIT của lượt claim. */
const RELEASE_DELAY_MS = 60_000;
/** ACCEPTED quá hạn này kể từ `sentAt` mà chưa có kết quả cuối → ERROR. */
export const POLL_DEADLINE_MS = 24 * 3_600_000;

export const TRANSACTION_TYPE: Record<DqgSubmissionKind, CsdlDuocTransactionType> = {
  STOCK_IN: 'stock-in',
  STOCK_OUT: 'stock-out',
  STOCK_TAKING: 'stock-taking',
};

/** Worker gửi (POST) và hỏi trạng thái (GET status) các phiếu trong `dqg_submissions`. */
@Injectable()
export class DqgSenderService {
  private readonly logger = new Logger(DqgSenderService.name);
  private sending = false;
  private polling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: CsdlDuocTransactionClient,
    private readonly accounts: DqgAccountService,
    private readonly producer: DqgProducerService,
  ) {}

  /**
   * Nhặt tối đa 20 phiếu PENDING đến hạn theo thứ tự `createdAt` rồi gửi lần lượt. Chỉ phiếu của chi nhánh đang kết nối
   * (chưa ngắt) có tài khoản ACTIVE. Chờ khi: chi nhánh còn phiếu tồn đầu chưa COMPLETED (trừ chính phiếu tồn đầu); phiếu
   * kiểm kho còn phiếu cũ hơn chưa xong; phiếu khác còn phiếu cũ hơn đang PENDING/SENDING/ACCEPTED chung số lô. Phiếu
   * cũ FAILED/ERROR/REJECTED không chặn. Trả số phiếu đã xử lý.
   */
  async sendDue(): Promise<number> {
    if (this.sending) return 0;
    this.sending = true;
    try {
      const claimed = await this.prisma.$queryRaw<{ id: string }[]>`
        UPDATE "dqg_submissions" SET "status" = 'SENDING'::"DqgSubmissionStatus", "updatedAt" = now()
        WHERE "id" IN (
          SELECT s."id" FROM "dqg_submissions" s
          JOIN "branch_dqg_connections" c ON c."branchId" = s."branchId" AND c."disconnectedAt" IS NULL
          JOIN "dqg_accounts" a ON a."id" = c."accountId" AND a."status" = 'ACTIVE'
          WHERE ((s."status" = 'PENDING' AND (s."nextAttemptAt" IS NULL OR s."nextAttemptAt" <= now()))
              OR (s."status" = 'SENDING'
                  AND s."updatedAt" < now() - make_interval(mins => ${STALE_SENDING_MINUTES}::int)))
            AND (s."slot" = ${OPENING_SLOT} OR NOT EXISTS (
                  SELECT 1 FROM "dqg_submissions" o
                  WHERE o."branchId" = s."branchId" AND o."slot" = ${OPENING_SLOT}
                    AND o."status" NOT IN ('COMPLETED', 'SKIPPED')))
            AND NOT EXISTS (
                  SELECT 1 FROM "dqg_submissions" p
                  WHERE p."branchId" = s."branchId" AND p."createdAt" < s."createdAt" AND p."id" <> s."id"
                    AND p."status" IN ('PENDING', 'SENDING', 'ACCEPTED')
                    AND (s."kind" = 'STOCK_TAKING' OR EXISTS (
                          SELECT 1 FROM jsonb_array_elements(COALESCE(p."payload"->'items', '[]'::jsonb)) pi
                          JOIN jsonb_array_elements(COALESCE(s."payload"->'items', '[]'::jsonb)) si
                            ON pi->>'batch_no' = si->>'batch_no')))
          ORDER BY s."createdAt"
          LIMIT ${SEND_BATCH}
          FOR UPDATE OF s SKIP LOCKED)
        RETURNING "id"`;
      if (!claimed.length) return 0;
      const rows = await this.prisma.dqgSubmission.findMany({
        where: { id: { in: claimed.map((row) => row.id) } },
        orderBy: { createdAt: 'asc' },
      });
      // Tài khoản vừa đăng nhập lỗi trong lượt này: các phiếu còn lại của nó trả về hàng đợi, không gọi tiếp.
      const loginFailed = new Set<string>();
      for (const row of rows) {
        try {
          await this.sendOne(row, loginFailed);
        } catch (error) {
          // Lỗi ngoài dự kiến (DB…): tính như lỗi tạm thời (tăng attempts + backoff), không kẹt ở SENDING.
          this.logger.error(`Gửi phiếu ${row.referenceNumber} lỗi`, error as Error);
          await this.failTemporarily(row, error);
        }
      }
      return rows.length;
    } finally {
      this.sending = false;
    }
  }

  /** Hỏi trạng thái các phiếu ACCEPTED (tối đa 50), cùng phiếu đã có kết quả nhưng còn `dirty` cần dựng lại. */
  async pollDue(): Promise<number> {
    if (this.polling) return 0;
    this.polling = true;
    try {
      // Hỏi phiếu lâu chưa hỏi nhất trước (không bỏ đói phiếu cuối hàng đợi), rồi tới phiếu `dirty` cần dựng lại.
      // Tài khoản đăng nhập lỗi thì tạm dừng cho tới khi đổi mật khẩu.
      const accepted = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT s."id" FROM "dqg_submissions" s
        JOIN "branch_dqg_connections" c ON c."branchId" = s."branchId"
        JOIN "dqg_accounts" a ON a."id" = c."accountId" AND a."status" = 'ACTIVE'
        WHERE s."status" = 'ACCEPTED'::"DqgSubmissionStatus" AND s."transactionId" IS NOT NULL
        ORDER BY COALESCE(s."lastPolledAt", s."sentAt") ASC NULLS FIRST
        LIMIT ${POLL_BATCH}`;
      const dirty = await this.prisma.dqgSubmission.findMany({
        where: { dirty: true, status: { in: ['COMPLETED', 'REJECTED', 'ERROR', 'FAILED'] } },
        orderBy: { updatedAt: 'asc' },
        take: POLL_BATCH,
      });
      const acceptedRows = await this.prisma.dqgSubmission.findMany({
        where: { id: { in: accepted.map((row) => row.id) } },
      });
      const order = new Map(accepted.map((row, index) => [row.id, index]));
      const rows = [...acceptedRows.sort((a, b) => order.get(a.id)! - order.get(b.id)!), ...dirty];
      for (const row of rows) {
        try {
          if (row.status === 'ACCEPTED') await this.pollOne(row);
          else await this.refreshDirty(row);
        } catch (error) {
          this.logger.warn(`Hỏi trạng thái phiếu ${row.referenceNumber} lỗi: ${(error as Error).message}`);
          await this.prisma.dqgSubmission.updateMany({
            where: { id: row.id, status: row.status },
            data: {
              lastError: (error as Error).message.slice(0, 2000),
              ...(row.status === 'ACCEPTED' ? { lastPolledAt: new Date() } : {}),
            },
          });
        }
      }
      return rows.length;
    } finally {
      this.polling = false;
    }
  }

  /** Hỏi trạng thái một phiếu ACCEPTED ngay (nút "Kiểm tra"); lỗi gọi CSDL Dược được ném ra cho người dùng thấy. */
  async checkNow(row: DqgSubmission): Promise<void> {
    await this.pollOne(row);
  }

  private async sendOne(row: DqgSubmission, loginFailed: Set<string>): Promise<void> {
    if (row.status !== 'SENDING') return;
    // Số GCN và tài khoản lấy theo kết nối LÚC GỬI: đổi số GCN sau khi kết nối vẫn áp cho phiếu đang chờ / gửi lại.
    const connection = await this.prisma.branchDqgConnection.findUnique({
      where: { branchId: row.branchId },
      select: { accountId: true, practiceLicenseCode: true, disconnectedAt: true },
    });
    if (!connection || connection.disconnectedAt || loginFailed.has(connection.accountId)) {
      return this.release(row.id);
    }

    const payload = row.slot === OPENING_SLOT && !row.payload ? await this.borrowOpening(row) : this.payloadOf(row);
    if (payload === 'WAIT') return this.release(row.id);
    await this.warnIfPredecessorsFailed(row);
    if (!payload) {
      await this.finish(row.id, { status: 'SKIPPED' });
      return;
    }

    let result: CsdlDuocSubmitResult;
    try {
      result = await this.client.submit(connection.accountId, TRANSACTION_TYPE[row.kind], {
        ...payload,
        practice_license_code: connection.practiceLicenseCode,
      });
    } catch (error) {
      if (error instanceof CsdlDuocHttpError && error.isAuthFailure) {
        // Không đăng nhập được: đánh dấu tài khoản, trả phiếu về hàng đợi (không tính lần thử) — tạm dừng tới khi đổi mật khẩu.
        loginFailed.add(connection.accountId);
        await this.accounts.markLoginFailed(connection.accountId, error.message);
        return this.release(row.id);
      }
      await this.failTemporarily(row, error);
      return;
    }
    if (result.outcome === 'invalid') {
      // 400: dữ liệu sai, gửi lại y nguyên không khá hơn — lưu body lỗi để sửa dữ liệu rồi bấm gửi lại.
      const lastError = `CSDL Dược từ chối dữ liệu (HTTP ${result.httpStatus})`;
      await this.finish(row.id, {
        status: 'FAILED',
        messages: { httpStatus: result.httpStatus, body: result.body } as Prisma.InputJsonObject,
        lastError,
        completedAt: new Date(),
      });
      await this.noteOpening(row, lastError);
      return;
    }
    await this.finish(row.id, {
      status: 'ACCEPTED',
      transactionId: result.transactionId,
      sentAt: new Date(),
      lastError: null,
      nextAttemptAt: null,
      messages: Prisma.DbNull,
    });
    if (row.slot === OPENING_SLOT) {
      await this.prisma.branchDqgConnection.updateMany({
        where: { branchId: row.branchId },
        data: { openingSentAt: new Date(), lastError: null },
      });
    }
  }

  private payloadOf(row: DqgSubmission): DqgPayload | null {
    return (row.payload as unknown as DqgPayload | null) ?? null;
  }

  /** Kết quả phiếu tồn đầu ghi vào kết nối để màn Kết nối hiện lỗi (null = xoá lỗi cũ). */
  private async noteOpening(row: DqgSubmission, error: string | null): Promise<void> {
    if (row.slot !== OPENING_SLOT) return;
    await this.prisma.branchDqgConnection.updateMany({
      where: { branchId: row.branchId },
      data: { lastError: error?.slice(0, 2000) ?? null },
    });
  }

  /**
   * Tồn đầu của chi nhánh chưa có lô nào hợp lệ (API cần ≥ 1 dòng): mượn dòng đầu của phiếu đầu tiên đang chờ với
   * số lượng 0 (tồn đầu 0 là hợp lệ). Chưa có phiếu nào để mượn → 'WAIT'.
   */
  private async borrowOpening(row: DqgSubmission): Promise<DqgPayload | 'WAIT'> {
    const [connection, donor] = await Promise.all([
      this.prisma.branchDqgConnection.findUnique({ where: { branchId: row.branchId }, select: { connectedAt: true } }),
      this.prisma.dqgSubmission.findFirst({
        where: {
          branchId: row.branchId,
          slot: { not: OPENING_SLOT },
          status: 'PENDING',
          payload: { not: Prisma.DbNull },
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const first = donor && this.payloadOf(donor)?.items[0];
    if (!connection || !first) return 'WAIT';
    const payload: DqgPayload = {
      transaction_date: toVietnamDateTime(new Date(connection.connectedAt.getTime() - 1000)),
      reason: 'opening-balance',
      reference_number: row.referenceNumber,
      items: [{ ...first, quantity: 0, system_quantity: undefined, actual_quantity: undefined }],
    };
    await this.prisma.dqgSubmission.update({
      where: { id: row.id },
      data: { payload: payload as unknown as Prisma.InputJsonObject, payloadHash: hashPayload(payload) },
    });
    return payload;
  }

  /** Phiếu cũ hơn cùng chi nhánh đã FAILED/ERROR/REJECTED không chặn gửi, chỉ ghi cảnh báo (sandbox có thể lệch tồn). */
  private async warnIfPredecessorsFailed(row: DqgSubmission): Promise<void> {
    const failed = await this.prisma.dqgSubmission.count({
      where: {
        branchId: row.branchId,
        createdAt: { lt: row.createdAt },
        status: { in: ['FAILED', 'ERROR', 'REJECTED'] },
      },
    });
    if (failed) {
      this.logger.warn(
        `Gửi phiếu ${row.referenceNumber} khi còn ${failed} phiếu cũ hơn của chi nhánh FAILED/ERROR/REJECTED`,
      );
    }
  }

  /** ACCEPTED không còn xử lý được (quá hạn / nguồn không biết mã giao dịch): ERROR kèm lý do. */
  private async failAccepted(row: DqgSubmission, reason: string): Promise<void> {
    const { count } = await this.prisma.dqgSubmission.updateMany({
      where: { id: row.id, status: 'ACCEPTED' },
      data: { status: 'ERROR', lastError: reason, completedAt: new Date(), lastPolledAt: new Date() },
    });
    if (!count) return;
    await this.noteOpening(row, reason);
    if (row.dirty) await this.refreshDirty({ ...row, status: 'ERROR' });
  }

  private async pollOne(row: DqgSubmission): Promise<void> {
    if (row.sentAt && Date.now() - row.sentAt.getTime() > POLL_DEADLINE_MS) {
      return this.failAccepted(row, 'Quá 24 giờ kể từ lúc gửi mà CSDL Dược chưa trả kết quả cuối');
    }
    const connection = await this.prisma.branchDqgConnection.findUnique({
      where: { branchId: row.branchId },
      select: { accountId: true },
    });
    if (!connection) throw new Error('Chi nhánh chưa có kết nối CSDL Dược');

    let result: CsdlDuocStatusResult;
    try {
      result = await this.client.getStatus(connection.accountId, TRANSACTION_TYPE[row.kind], row.transactionId!);
    } catch (error) {
      if (error instanceof CsdlDuocHttpError && error.status === 404) {
        return this.failAccepted(row, 'CSDL Dược không tìm thấy giao dịch (HTTP 404)');
      }
      if (error instanceof CsdlDuocHttpError && error.isAuthFailure) {
        await this.accounts.markLoginFailed(connection.accountId, error.message);
      }
      throw error;
    }
    const terminal =
      result.status === 'completed'
        ? 'COMPLETED'
        : result.status === 'rejected'
          ? 'REJECTED'
          : result.status === 'error'
            ? 'ERROR'
            : null;
    if (!terminal) {
      await this.prisma.dqgSubmission.updateMany({
        where: { id: row.id, status: 'ACCEPTED' },
        data: { lastPolledAt: new Date() },
      });
      return;
    }
    const lastError = terminal === 'COMPLETED' ? null : ((result.messages.join('; ') || null)?.slice(0, 2000) ?? null);
    const { count } = await this.prisma.dqgSubmission.updateMany({
      where: { id: row.id, status: 'ACCEPTED' },
      data: {
        status: terminal,
        messages: result.messages,
        completedAt: new Date(),
        lastPolledAt: new Date(),
        // Bản đã được CSDL Dược chấp nhận: cơ sở dựng phiếu bù nếu chứng từ sau đó về ròng 0.
        ...(terminal === 'COMPLETED' && row.payload ? { completedPayload: row.payload as Prisma.InputJsonObject } : {}),
        lastError,
      },
    });
    if (!count) return;
    await this.noteOpening(row, terminal === 'COMPLETED' ? null : (lastError ?? 'Phiếu tồn đầu không được chấp nhận'));
    if (row.dirty) await this.refreshDirty({ ...row, status: terminal });
  }

  /** Chứng từ có movement mới trong lúc phiếu đang gửi: dựng lại, payload khác thì gửi lại, giống thì bỏ `dirty`. */
  private async refreshDirty(row: DqgSubmission): Promise<void> {
    const branch = row.refType && row.refId ? await this.producer.findLinkedBranch(row.branchId) : null;
    if (branch && row.refType && row.refId) await this.producer.refreshGroup(branch, row.refType, row.refId);
    await this.prisma.dqgSubmission.updateMany({
      where: { id: row.id, dirty: true, status: { notIn: ['SENDING', 'ACCEPTED'] } },
      data: { dirty: false },
    });
  }

  /** Lỗi tạm thời: backoff rồi thử lại; quá 8 lần thì ERROR. */
  private async failTemporarily(row: DqgSubmission, error: unknown): Promise<void> {
    const attempts = row.attempts + 1;
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
    const status = error instanceof CsdlDuocHttpError ? error.status : null;
    this.logger.warn(`Gửi phiếu ${row.referenceNumber} lần ${attempts} lỗi tạm thời: ${message}`);
    if (attempts >= MAX_ATTEMPTS) {
      await this.finish(row.id, {
        status: 'ERROR',
        attempts,
        lastError: message,
        completedAt: new Date(),
        messages: { httpStatus: status } as Prisma.InputJsonObject,
      });
      await this.noteOpening(row, message);
      return;
    }
    const delay = Math.min(BACKOFF_BASE_MS * 2 ** (attempts - 1), BACKOFF_MAX_MS);
    await this.finish(row.id, {
      status: 'PENDING',
      attempts,
      lastError: message,
      nextAttemptAt: new Date(Date.now() + delay),
    });
  }

  /** Trả phiếu về PENDING nhưng hẹn lại sau 60 s để không chiếm chỗ trong LIMIT mỗi lượt claim. */
  private release(id: string) {
    return this.finish(id, { status: 'PENDING', nextAttemptAt: new Date(Date.now() + RELEASE_DELAY_MS) });
  }

  /** Ghi kết quả của lượt gửi; chỉ khi phiếu vẫn đang SENDING (gửi lại / producer không bị đè). */
  private async finish(id: string, data: Prisma.DqgSubmissionUncheckedUpdateManyInput): Promise<void> {
    await this.prisma.dqgSubmission.updateMany({ where: { id, status: 'SENDING' }, data });
  }
}
