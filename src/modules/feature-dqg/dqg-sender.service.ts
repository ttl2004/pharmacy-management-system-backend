import { Injectable, Logger } from '@nestjs/common';
import { DqgSubmission, DqgSubmissionKind, DqgSubmissionStatus, Prisma } from '@prisma/client';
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

const DIRTY_BATCH = 50;
/** Phiếu SENDING quá lâu (process chết giữa chừng) được gửi lại. */
const STALE_SENDING_MINUTES = 15;
/** Trạng thái được phép gửi: chưa gửi, bị từ chối / lỗi (gửi lại). ACCEPTED quá hạn xét riêng. */
const SENDABLE: DqgSubmissionStatus[] = ['PENDING', 'FAILED', 'REJECTED', 'ERROR'];
/** ACCEPTED quá hạn này kể từ `sentAt` mà chưa có kết quả cuối → ERROR. */
export const POLL_DEADLINE_MS = 24 * 3_600_000;

export const TRANSACTION_TYPE: Record<DqgSubmissionKind, CsdlDuocTransactionType> = {
  STOCK_IN: 'stock-in',
  STOCK_OUT: 'stock-out',
  STOCK_TAKING: 'stock-taking',
};

export interface DqgSkipped {
  id: string;
  docCode: string;
  reason: string;
}

export interface DqgSendOutcome {
  /** Id các phiếu đã gửi thành công (CSDL Dược trả Accepted). */
  sentIds: string[];
  skipped: DqgSkipped[];
}

export interface DqgCheckOutcome {
  /** Id các phiếu đã hỏi trạng thái thành công (kể cả khi vẫn đang xử lý). */
  checkedIds: string[];
  errors: DqgSkipped[];
}

type SendStep = { ok: true } | { ok: false; reason: string };

/** Gửi (POST) và kiểm tra (GET status) các phiếu trong `dqg_submissions` theo yêu cầu của người dùng. */
@Injectable()
export class DqgSenderService {
  private readonly logger = new Logger(DqgSenderService.name);
  private refreshing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: CsdlDuocTransactionClient,
    private readonly accounts: DqgAccountService,
    private readonly producer: DqgProducerService,
  ) {}

  /**
   * Gửi các phiếu theo thứ tự `createdAt`. Phiếu không đủ điều kiện thì bỏ qua kèm lý do (không đổi trạng thái):
   * trạng thái không gửi được; chi nhánh chưa kết nối / tài khoản đăng nhập lỗi; chi nhánh còn phiếu tồn đầu chưa
   * COMPLETED (trừ chính phiếu tồn đầu); phiếu kiểm kho còn phiếu cũ hơn chưa xong; phiếu khác còn phiếu cũ hơn
   * PENDING/SENDING/ACCEPTED chung số lô. Phiếu cũ FAILED/ERROR/REJECTED không chặn. Phiếu cũ đang ACCEPTED được hỏi
   * trạng thái trước khi xét. Lỗi tạm thời không tự thử lại: ghi `lastError`, phiếu về PENDING để người dùng gửi lại.
   */
  async sendByIds(ids: string[]): Promise<DqgSendOutcome> {
    const outcome: DqgSendOutcome = { sentIds: [], skipped: [] };
    if (!ids.length) return outcome;
    const rows = await this.prisma.dqgSubmission.findMany({
      where: { id: { in: ids } },
      orderBy: { createdAt: 'asc' },
    });
    const loginFailed = new Set<string>();
    for (const row of rows) {
      let step: SendStep;
      try {
        step = await this.sendRow(row, loginFailed);
      } catch (error) {
        // Lỗi ngoài dự kiến (DB…): ghi như lỗi tạm thời, không kẹt ở SENDING.
        this.logger.error(`Gửi phiếu ${row.referenceNumber} lỗi`, error as Error);
        step = await this.failTemporarily(row, error);
      }
      if (step.ok) outcome.sentIds.push(row.id);
      else outcome.skipped.push({ id: row.id, docCode: row.referenceNumber, reason: step.reason });
    }
    return outcome;
  }

  /** Hỏi trạng thái các phiếu ACCEPTED theo danh sách id (phiếu khác bị bỏ qua); lỗi từng phiếu được gom lại. */
  async checkByIds(ids: string[]): Promise<DqgCheckOutcome> {
    const outcome: DqgCheckOutcome = { checkedIds: [], errors: [] };
    if (!ids.length) return outcome;
    const rows = await this.prisma.dqgSubmission.findMany({
      where: { id: { in: ids }, status: 'ACCEPTED', transactionId: { not: null } },
      orderBy: [{ lastPolledAt: { sort: 'asc', nulls: 'first' } }, { sentAt: 'asc' }],
    });
    for (const row of rows) {
      try {
        await this.pollOne(row);
        outcome.checkedIds.push(row.id);
      } catch (error) {
        const reason = (error as Error).message.slice(0, 2000);
        this.logger.warn(`Hỏi trạng thái phiếu ${row.referenceNumber} lỗi: ${reason}`);
        await this.prisma.dqgSubmission.updateMany({
          where: { id: row.id, status: 'ACCEPTED' },
          data: { lastError: reason, lastPolledAt: new Date() },
        });
        outcome.errors.push({ id: row.id, docCode: row.referenceNumber, reason });
      }
    }
    return outcome;
  }

  /** Dựng lại các phiếu đã có kết quả nhưng còn `dirty` (chứng từ đổi trong lúc đang gửi). Chỉ đọc sổ kho, không gọi CSDL Dược. */
  async refreshDirtyDue(): Promise<number> {
    if (this.refreshing) return 0;
    this.refreshing = true;
    try {
      const dirty = await this.prisma.dqgSubmission.findMany({
        where: { dirty: true, status: { in: ['COMPLETED', 'REJECTED', 'ERROR', 'FAILED'] } },
        orderBy: { updatedAt: 'asc' },
        take: DIRTY_BATCH,
      });
      for (const row of dirty) {
        try {
          await this.refreshDirty(row);
        } catch (error) {
          this.logger.warn(`Dựng lại phiếu ${row.referenceNumber} lỗi: ${(error as Error).message}`);
        }
      }
      return dirty.length;
    } finally {
      this.refreshing = false;
    }
  }

  /** Hỏi trạng thái một phiếu ACCEPTED ngay (nút "Kiểm tra"); lỗi gọi CSDL Dược được ném ra cho người dùng thấy. */
  async checkNow(row: DqgSubmission): Promise<void> {
    await this.pollOne(row);
  }

  /** Phiếu có gửi được không (trạng thái hiện tại); trả lý do nếu không. */
  sendBlockReason(row: Pick<DqgSubmission, 'status' | 'sentAt' | 'updatedAt'>): string | null {
    if (SENDABLE.includes(row.status)) return null;
    if (row.status === 'ACCEPTED') {
      if (row.sentAt && Date.now() - row.sentAt.getTime() > POLL_DEADLINE_MS) return null;
      return 'Phiếu đang chờ CSDL Dược trả kết quả, bấm Kiểm tra';
    }
    if (row.status === 'SENDING') {
      return Date.now() - row.updatedAt.getTime() > STALE_SENDING_MINUTES * 60_000
        ? null
        : 'Phiếu đang được gửi, vui lòng chờ';
    }
    if (row.status === 'COMPLETED') return 'Phiếu đã được CSDL Dược chấp nhận';
    return 'Phiếu đã bị bỏ qua (không có dòng hợp lệ nào để gửi)';
  }

  /** Điều kiện → claim (SENDING) → gửi một phiếu. */
  private async sendRow(initial: DqgSubmission, loginFailed: Set<string>): Promise<SendStep> {
    let row = initial;
    const blocked = this.sendBlockReason(row);
    if (blocked) return { ok: false, reason: blocked };

    const connection = await this.prisma.branchDqgConnection.findUnique({
      where: { branchId: row.branchId },
      select: { accountId: true, disconnectedAt: true, account: { select: { status: true } } },
    });
    if (!connection || connection.disconnectedAt) {
      return { ok: false, reason: 'Chi nhánh chưa kết nối CSDL Dược' };
    }
    if (connection.account.status !== 'ACTIVE' || loginFailed.has(connection.accountId)) {
      return { ok: false, reason: 'Tài khoản chuỗi đăng nhập lỗi, hãy cập nhật mật khẩu ở màn Kết nối' };
    }

    // Gửi lại phiếu đã có kết quả: dựng lại từ sổ kho trước (producer có thể đổi payload / trạng thái).
    if (row.status !== 'PENDING' && row.refType && row.refId) {
      const branch = await this.producer.findLinkedBranch(row.branchId);
      if (branch) await this.producer.refreshGroup(branch, row.refType, row.refId);
      const fresh = await this.prisma.dqgSubmission.findUnique({ where: { id: row.id } });
      if (!fresh) return { ok: false, reason: 'Phiếu không còn tồn tại' };
      row = fresh;
      const again = this.sendBlockReason(row);
      if (again) return { ok: false, reason: again };
    }
    if (!row.payload && row.slot !== OPENING_SLOT) {
      return { ok: false, reason: 'Phiếu không còn dòng hợp lệ nào để gửi (xem cảnh báo của phiếu)' };
    }

    const waiting = await this.waitingReason(row);
    if (waiting) return { ok: false, reason: waiting };

    // Chốt quyền gửi: chỉ một lượt gửi phiếu này (bấm đúp / hai request cùng lúc không gửi trùng).
    const { count } = await this.prisma.dqgSubmission.updateMany({
      where: {
        id: row.id,
        OR: [
          { status: { in: [...SENDABLE, 'ACCEPTED'] } },
          { status: 'SENDING', updatedAt: { lt: new Date(Date.now() - STALE_SENDING_MINUTES * 60_000) } },
        ],
        updatedAt: row.updatedAt,
      },
      data: {
        status: 'SENDING',
        attempts: 0,
        nextAttemptAt: null,
        lastError: null,
        transactionId: null,
        messages: Prisma.DbNull,
        completedAt: null,
        lastPolledAt: null,
        dirty: false,
      },
    });
    if (!count) return { ok: false, reason: 'Phiếu vừa đổi trạng thái, thử lại sau' };
    return this.sendOne({ ...row, status: 'SENDING' }, connection.accountId, loginFailed);
  }

  /**
   * Lý do phiếu phải chờ phiếu khác (null = được gửi). Phiếu cũ đang ACCEPTED được hỏi trạng thái trước rồi xét lại.
   */
  private async waitingReason(row: DqgSubmission): Promise<string | null> {
    for (let round = 0; round < 2; round++) {
      const blockers = await this.blockersOf(row);
      if (!blockers.length) return null;
      const accepted = blockers.filter((b) => b.status === 'ACCEPTED');
      if (round === 0 && accepted.length === blockers.length) {
        await this.checkByIds(accepted.map((b) => b.id));
        continue;
      }
      const first = blockers[0];
      if (first.status === 'ACCEPTED') {
        return `Phiếu ${first.referenceNumber} đang chờ CSDL Dược trả kết quả, bấm Kiểm tra`;
      }
      if (first.status === 'SENDING') return `Phiếu ${first.referenceNumber} đang được gửi, vui lòng chờ`;
      return `Cần gửi ${first.referenceNumber} trước`;
    }
    return null;
  }

  /** Phiếu chặn `row`: tồn đầu chưa xong (nếu `row` không phải tồn đầu) và phiếu cũ hơn chung lô / mọi phiếu cũ nếu là kiểm kho. */
  private async blockersOf(row: DqgSubmission) {
    return this.prisma.$queryRaw<{ id: string; referenceNumber: string; status: DqgSubmissionStatus }[]>`
      SELECT b."id", b."referenceNumber", b."status" FROM (
        SELECT o."id", o."referenceNumber", o."status", 0 AS "rank", o."createdAt" FROM "dqg_submissions" o
        WHERE ${row.slot === OPENING_SLOT ? Prisma.sql`FALSE` : Prisma.sql`TRUE`}
          AND o."branchId" = ${row.branchId}::uuid AND o."slot" = ${OPENING_SLOT} AND o."id" <> ${row.id}::uuid
          AND o."status" NOT IN ('COMPLETED', 'SKIPPED')
        UNION ALL
        SELECT p."id", p."referenceNumber", p."status", 1 AS "rank", p."createdAt" FROM "dqg_submissions" p
        WHERE p."branchId" = ${row.branchId}::uuid AND p."createdAt" < ${row.createdAt} AND p."id" <> ${row.id}::uuid
          AND p."status" IN ('PENDING', 'SENDING', 'ACCEPTED')
          AND (${row.kind === 'STOCK_TAKING'} OR EXISTS (
                SELECT 1 FROM jsonb_array_elements(COALESCE(p."payload"->'items', '[]'::jsonb)) pi
                JOIN jsonb_array_elements(COALESCE(${JSON.stringify((row.payload as unknown as DqgPayload | null)?.items ?? [])}::jsonb, '[]'::jsonb)) si
                  ON pi->>'batch_no' = si->>'batch_no'))
      ) b ORDER BY b."rank", b."createdAt"`;
  }

  private async sendOne(row: DqgSubmission, accountId: string, loginFailed: Set<string>): Promise<SendStep> {
    // Số GCN lấy theo kết nối LÚC GỬI: đổi số GCN sau khi kết nối vẫn áp cho phiếu đang chờ / gửi lại.
    const connection = await this.prisma.branchDqgConnection.findUnique({
      where: { branchId: row.branchId },
      select: { practiceLicenseCode: true },
    });
    if (!connection) return this.release(row.id, 'Chi nhánh chưa kết nối CSDL Dược');

    const payload = row.slot === OPENING_SLOT && !row.payload ? await this.borrowOpening(row) : this.payloadOf(row);
    if (payload === 'WAIT') {
      return this.release(row.id, 'Chưa có phiếu nào để lập tồn đầu, chờ phiếu nhập/xuất đầu tiên của chi nhánh');
    }
    await this.warnIfPredecessorsFailed(row);
    if (!payload) {
      await this.finish(row.id, { status: 'SKIPPED' });
      return { ok: false, reason: 'Phiếu không có dòng hợp lệ nào để gửi, đã bỏ qua' };
    }

    let result: CsdlDuocSubmitResult;
    try {
      result = await this.client.submit(accountId, TRANSACTION_TYPE[row.kind], {
        ...payload,
        practice_license_code: connection.practiceLicenseCode,
      });
    } catch (error) {
      if (error instanceof CsdlDuocHttpError && error.isAuthFailure) {
        // Không đăng nhập được: đánh dấu tài khoản, trả phiếu về PENDING (không tính lần thử).
        loginFailed.add(accountId);
        await this.accounts.markLoginFailed(accountId, error.message);
        return this.release(row.id, `Tài khoản chuỗi đăng nhập lỗi: ${error.message}`.slice(0, 2000));
      }
      return this.failTemporarily(row, error);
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
      return { ok: false, reason: `${lastError}, xem chi tiết phiếu` };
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
    return { ok: true };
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

  /** Lỗi tạm thời: ghi lỗi, trả về PENDING; không tự thử lại — người dùng bấm gửi lại (HTTP client đã backoff sẵn). */
  private async failTemporarily(row: DqgSubmission, error: unknown): Promise<SendStep> {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
    this.logger.warn(`Gửi phiếu ${row.referenceNumber} lỗi tạm thời: ${message}`);
    await this.finish(row.id, { status: 'PENDING', attempts: row.attempts + 1, lastError: message });
    await this.noteOpening(row, message);
    return { ok: false, reason: `Gửi lỗi tạm thời: ${message}` };
  }

  /** Trả phiếu về PENDING (không tính lần thử) và báo lý do chưa gửi được. */
  private async release(id: string, reason: string): Promise<SendStep> {
    await this.finish(id, { status: 'PENDING' });
    return { ok: false, reason };
  }

  /** Ghi kết quả của lượt gửi; chỉ khi phiếu vẫn đang SENDING (gửi lại / producer không bị đè). */
  private async finish(id: string, data: Prisma.DqgSubmissionUncheckedUpdateManyInput): Promise<void> {
    await this.prisma.dqgSubmission.updateMany({ where: { id, status: 'SENDING' }, data });
  }
}
