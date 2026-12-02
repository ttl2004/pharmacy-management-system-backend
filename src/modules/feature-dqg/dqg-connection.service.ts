import { Injectable, Logger } from '@nestjs/common';
import { DqgAccountKind, DqgAccountStatus, Prisma } from '@prisma/client';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { DqgAccountService, maskUsername, type DqgAccountView } from 'src/providers/csdl-duoc/dqg-account.service';
import { AuthRole } from 'src/common/types/common.enum';
import { assertBranchInScope, resolveBranchScope } from 'src/modules/feature-auth/permission/branch-scope';
import { permissionError } from 'src/modules/feature-auth/permission/permission.error';
import { OPEN_STATUSES } from 'src/modules/feature-catalog/drug/drug-sync-run.service';
import { DqgPayloadBuilder, hashPayload, OPENING_SLOT } from './dqg-payload.builder';
import { DqgProducerService } from './dqg-producer.service';
import {
  ConnectDqgBranchRequest,
  TestDqgChainAccountRequest,
  UpdateDqgChainAccountRequest,
} from './dtos/dqg-connection.request';

export type DqgConnectionStatus = 'not_connected' | 'needs_mapping' | 'sync_error' | 'connected';

export interface DqgBranchConnectionDto {
  branchId: string;
  branchName: string;
  status: DqgConnectionStatus;
  connectionType: 'retail' | 'chain' | null;
  usernameMasked: string | null;
  storeId: string | null;
  practiceLicenseCode: string | null;
  connectedAt: string | null;
  lastError: string | null;
  errorCount: number;
  /** Số dòng tồn đầu sẽ khai nếu kết nối ngay (0 nếu đã từng gửi tồn đầu hoặc kho trống). */
  openingLotCount: number;
}

/** Phiếu ở các trạng thái này tính là "lỗi cần xử lý" (khớp `rejected`/`error` của FE). */
export const DQG_FAILED_STATUSES = ['REJECTED', 'ERROR', 'FAILED'] as const;

const ACCOUNT_SELECT = { id: true, kind: true, username: true, status: true, lastLoginError: true } as const;

/** Chặn cứng theo vai trò: thao tác ghi kết nối CSDL Dược chỉ SUPER_ADMIN, không phụ thuộc quyền được tick. */
function assertSuperAdmin(actor: RequestActor): void {
  if (actor.user.role !== AuthRole.SUPER_ADMIN) {
    throw permissionError(
      ErrorCode.PERMISSION_DENIED,
      'Chỉ Quản trị toàn hệ thống được kết nối / sửa kết nối CSDL Dược',
    );
  }
}

/** Kết nối chi nhánh với CSDL Dược: danh sách/trạng thái, kết nối (kèm tồn đầu), ngắt, đổi tài khoản cơ sở chính (chuỗi). */
@Injectable()
export class DqgConnectionService {
  private readonly logger = new Logger(DqgConnectionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: DqgAccountService,
    private readonly builder: DqgPayloadBuilder,
    private readonly producer: DqgProducerService,
    private readonly audit: AuditLogService,
  ) {}

  async list(actor: RequestActor) {
    const scope = resolveBranchScope(actor.user);
    const [items, unmappedDrugCount, chain] = await Promise.all([
      this.items(scope.kind === 'BRANCH' ? scope.branchId : undefined),
      this.countUnmappedDrugs(),
      scope.kind === 'ALL' ? this.accounts.getChainAccount() : null,
    ]);
    // Trạng thái needs_mapping phụ thuộc số thuốc chưa ghép (chung toàn chuỗi).
    const isSuperAdmin = actor.user.role === AuthRole.SUPER_ADMIN;
    const chainAccount = chain && (await this.chainAccountView(chain, isSuperAdmin));
    return {
      items: items.map((item) => ({ ...item, status: this.withMapping(item.status, unmappedDrugCount) })),
      chainAccount,
      unmappedDrugCount,
      canManage: isSuperAdmin,
    };
  }

  /** Dạng `chainAccount` trả cho FE (kèm số chi nhánh đang dùng); `username` đầy đủ chỉ khi `withUsername` (SUPER_ADMIN). */
  private async chainAccountView(chain: DqgAccountView, withUsername = false) {
    return {
      ...(withUsername ? { username: chain.username } : {}),
      usernameMasked: chain.usernameMasked,
      connectedAt: chain.createdAt.toISOString(),
      branchCount: await this.prisma.branchDqgConnection.count({
        where: { accountId: chain.id, disconnectedAt: null },
      }),
      status: chain.status,
      lastLoginError: chain.lastLoginError,
    };
  }

  async status(actor: RequestActor) {
    const scope = resolveBranchScope(actor.user);
    const branchId = scope.kind === 'BRANCH' ? scope.branchId : undefined;
    const submissionWhere = (statuses: string[]) =>
      ({ branchId, status: { in: statuses } }) as Prisma.DqgSubmissionWhereInput;
    const [connections, chain, unmappedDrugCount, pendingCount, rejectedCount, lastSync] = await Promise.all([
      this.prisma.branchDqgConnection.count({ where: { branchId, disconnectedAt: null } }),
      scope.kind === 'ALL' ? this.accounts.getChainAccount() : null,
      this.countUnmappedDrugs(),
      this.prisma.dqgSubmission.count({ where: submissionWhere(['PENDING', 'SENDING']) }),
      this.prisma.dqgSubmission.count({ where: submissionWhere([...DQG_FAILED_STATUSES]) }),
      this.prisma.drugSyncRun.findFirst({
        where: { status: 'SUCCEEDED' },
        orderBy: { finishedAt: 'desc' },
        select: { finishedAt: true },
      }),
    ]);
    return {
      mode: connections > 0 || chain ? 'live' : 'disabled',
      unmappedDrugCount,
      pendingCount,
      rejectedCount,
      masterDataSyncedAt: lastSync?.finishedAt?.toISOString() ?? null,
    };
  }

  /**
   * Kết nối (hoặc sửa thiết lập / kết nối lại) một chi nhánh. Tài khoản chuỗi lấy từ Cài đặt (chưa có → 1628), chi nhánh chỉ nhập GCN + mã cơ sở;
   * lần đầu có `pushOpeningBalance` thì chụp tồn đầu: khoá các lô của chi nhánh (transaction kho đang chạy phải xong
   * trước) rồi tạo phiếu `TONDAU-<mã CN>`. Đã từng gửi tồn đầu thì không tạo lại.
   */
  async connect(branchId: string, dto: ConnectDqgBranchRequest, actor: RequestActor) {
    assertSuperAdmin(actor);
    assertBranchInScope(resolveBranchScope(actor.user), branchId);
    const branch = await this.prisma.branch.findFirst({
      where: { id: branchId, isDeleted: false },
      select: { id: true, code: true, name: true },
    });
    if (!branch) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Chi nhánh không tồn tại' });

    const kind = dto.connectionType === 'chain' ? DqgAccountKind.CHAIN : DqgAccountKind.RETAIL;
    if (kind === DqgAccountKind.RETAIL) {
      // Hệ thống chỉ làm chuỗi: chi nhánh đã có kết nối retail cũ vẫn sửa được thiết lập.
      const existing = await this.prisma.branchDqgConnection.findUnique({
        where: { branchId },
        select: { connectionType: true },
      });
      if (existing?.connectionType !== DqgAccountKind.RETAIL) {
        throw this.badRequest('Hệ thống chỉ hỗ trợ kết nối kiểu chuỗi nhà thuốc');
      }
    }
    const account = await this.resolveAccount(kind, branchId);

    const outcome = await this.prisma.$transaction(
      async (tx) => {
        // Khoá theo chi nhánh: hai lệnh kết nối đồng thời không cùng tạo phiếu tồn đầu.
        await lockAdvisoryKeys(tx, [`dqg-link:${branchId}`]);
        const current = await tx.branchDqgConnection.findUnique({ where: { branchId } });
        const hasOpening = !!(await tx.dqgSubmission.findFirst({
          where: { branchId, slot: OPENING_SLOT },
          select: { id: true },
        }));
        const openingBalanceAlreadySent = !!current?.openingSentAt;
        const createOpening = dto.pushOpeningBalance && !openingBalanceAlreadySent && !hasOpening;
        // Khoá dòng các lô: tồn chụp không lệch với movement vừa commit.
        if (createOpening) {
          await tx.$queryRaw`SELECT "id" FROM "stock_batches" WHERE "branchId" = ${branchId}::uuid ORDER BY "id" FOR UPDATE`;
        }
        const connectedAt = current?.connectedAt ?? new Date();
        const data = {
          accountId: account.id,
          connectionType: kind,
          practiceLicenseCode: dto.practiceLicenseCode,
          storeId: dto.storeId ?? null,
          disconnectedAt: null,
          lastError: null,
          updatedAt: new Date(),
          updatedBy: actor.user.userId,
        };
        await tx.branchDqgConnection.upsert({
          where: { branchId },
          create: { branchId, ...data, connectedAt, createdBy: actor.user.userId },
          update: data,
        });

        let openingBalance: { txId: string; lineCount: number } | null = null;
        let openingBalanceSkippedEmpty = false;
        if (createOpening) {
          const opening = await this.builder.buildOpening({ id: branch.id, code: branch.code, connectedAt }, tx);
          // Kho trống / không dòng hợp lệ: không tạo phiếu (sandbox từ chối phiếu rỗng).
          if (!opening.payload?.items.length) openingBalanceSkippedEmpty = true;
          else {
            const row = await tx.dqgSubmission.create({
              data: {
                branchId,
                kind: opening.kind,
                reason: opening.reason,
                slot: OPENING_SLOT,
                referenceNumber: opening.referenceNumber,
                payload: opening.payload ? (opening.payload as unknown as Prisma.InputJsonObject) : undefined,
                payloadHash: opening.payload ? hashPayload(opening.payload) : null,
                warnings: opening.warnings,
              },
              select: { id: true },
            });
            openingBalance = { txId: row.id, lineCount: opening.payload.items.length };
          }
        }

        await this.audit.record(tx, auditActorOf(actor), [
          {
            event: 'DQG_CONNECTION.CONNECTED',
            entityType: 'branch_dqg_connections',
            entityId: branchId,
            entityLabel: branch.code,
            branchIds: [branchId],
            searchTerms: [branch.code, branch.name],
            before: current && this.auditView(current),
            after: { ...this.auditView(data), openingCreated: !!openingBalance },
          },
        ]);
        return {
          openingBalance,
          openingBalanceSkippedEmpty,
          openingBalanceAlreadySent,
          disconnectedAt: current?.disconnectedAt ?? null,
        };
      },
      { timeout: 60_000 },
    );

    // Kết nối lại sau thời gian ngắt: movement phát sinh lúc ngắt có thể nằm sau con trỏ quét, kéo con trỏ về lúc ngắt
    // (quét lại an toàn vì producer idempotent).
    if (outcome.disconnectedAt) await this.producer.rewindCursor(outcome.disconnectedAt);

    const [[connection], skippedCount, unmappedDrugCount] = await Promise.all([
      this.items(branchId),
      this.prisma.dqgSubmission.count({ where: { branchId, status: 'SKIPPED' } }),
      this.countUnmappedDrugs(),
    ]);
    return {
      connection: { ...connection, status: this.withMapping(connection.status, unmappedDrugCount) },
      skippedCount,
      openingBalance: outcome.openingBalance ?? undefined,
      openingBalanceSkippedEmpty: outcome.openingBalanceSkippedEmpty,
      openingBalanceAlreadySent: outcome.openingBalanceAlreadySent,
      unmappedDrugCount,
    };
  }

  /** Ngắt kết nối: chỉ đặt `disconnectedAt` (giữ `openingSentAt`); phiếu đang chờ không được gửi nữa. */
  async disconnect(branchId: string, actor: RequestActor): Promise<void> {
    assertSuperAdmin(actor);
    assertBranchInScope(resolveBranchScope(actor.user), branchId);
    await this.prisma.$transaction(async (tx) => {
      await lockAdvisoryKeys(tx, [`dqg-link:${branchId}`]);
      const current = await tx.branchDqgConnection.findFirst({
        where: { branchId, disconnectedAt: null },
        include: { branch: { select: { code: true, name: true } } },
      });
      if (!current) {
        throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Chi nhánh chưa kết nối CSDL Dược' });
      }
      const now = new Date();
      await tx.branchDqgConnection.update({
        where: { branchId },
        data: { disconnectedAt: now, updatedAt: now, updatedBy: actor.user.userId },
      });
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'DQG_CONNECTION.DISCONNECTED',
          entityType: 'branch_dqg_connections',
          entityId: branchId,
          entityLabel: current.branch.code,
          branchIds: [branchId],
          searchTerms: [current.branch.code, current.branch.name],
          before: this.auditView(current),
          after: { ...this.auditView(current), disconnectedAt: now.toISOString() },
        },
      ]);
    });
  }

  /**
   * Đổi tài khoản cơ sở chính. Cùng tên đăng nhập = chỉ đổi mật khẩu; khác tên = đổi tại chỗ (giữ id tài khoản), chặn
   * khi còn phiếu chờ kết quả. Chưa có tài khoản chuỗi thì tạo mới. Chỉ SUPER_ADMIN.
   */
  async updateChainAccount(dto: UpdateDqgChainAccountRequest, actor: RequestActor) {
    assertSuperAdmin(actor);
    const chain = await this.accounts.getChainAccount();
    const currentUsername = await this.accounts.getChainUsername();
    if (!chain || !currentUsername) {
      // Đăng nhập thử rồi mới lưu; không ghi tên đăng nhập đầy đủ vào nhật ký.
      const { account: created, created: isNew } = await this.accounts.upsert(
        DqgAccountKind.CHAIN,
        dto.username,
        dto.password,
        actor.user.userId,
      );
      // Request đồng thời cùng tên: request sau thấy tài khoản đã có → coi là đổi mật khẩu, không ghi CREATED lần hai.
      await this.prisma.$transaction((tx) =>
        this.audit.record(tx, auditActorOf(actor), [
          isNew
            ? {
                event: 'DQG_ACCOUNT.CREATED',
                entityType: 'dqg_accounts',
                entityId: created.id,
                entityLabel: created.usernameMasked,
                branchIds: [],
                after: { usernameMasked: created.usernameMasked },
              }
            : {
                event: 'DQG_ACCOUNT.PASSWORD_CHANGED',
                entityType: 'dqg_accounts',
                entityId: created.id,
                entityLabel: created.usernameMasked,
                branchIds: [],
              },
        ]),
      );
      return this.chainAccountView(created, true);
    }
    const actorId = actor.user.userId;
    const sameUser = dto.username === currentUsername;
    // Chặn đổi tài khoản ngầm: chế độ đổi mật khẩu mà tên khác tài khoản hiện tại.
    if (dto.mode === 'password' && !sameUser) {
      throw new ErrorException({
        code: ErrorCode.DQG_CHAIN_USERNAME_MISMATCH,
        message: 'Tên đăng nhập khác tài khoản hiện tại. Chọn đổi sang tài khoản khác nếu muốn đổi tài khoản.',
      });
    }
    const updated = sameUser
      ? await this.accounts.changePassword(chain.id, dto.password, actorId)
      : await this.accounts.changeChainUsername(chain.id, dto.username, dto.password, actorId);

    // Không ghi mật khẩu và không ghi tên đăng nhập đầy đủ vào nhật ký.
    const branchIds = sameUser
      ? []
      : (
          await this.prisma.branchDqgConnection.findMany({
            where: { accountId: chain.id, disconnectedAt: null },
            select: { branchId: true },
          })
        ).map((row) => row.branchId);
    await this.prisma.$transaction((tx) =>
      this.audit.record(tx, auditActorOf(actor), [
        sameUser
          ? {
              event: 'DQG_ACCOUNT.PASSWORD_CHANGED',
              entityType: 'dqg_accounts',
              entityId: chain.id,
              entityLabel: chain.usernameMasked,
              branchIds,
            }
          : {
              event: 'DQG_ACCOUNT.CHANGED',
              entityType: 'dqg_accounts',
              entityId: chain.id,
              entityLabel: updated.usernameMasked,
              branchIds,
              before: { usernameMasked: chain.usernameMasked },
              after: { usernameMasked: updated.usernameMasked },
            },
      ]),
    );
    return this.chainAccountView(updated, true);
  }

  /**
   * Xoá tài khoản chuỗi đã lưu trong hệ thống (không đụng tới tài khoản trên CSDL Dược). Chặn khi còn chi nhánh đang kết nối
   * bằng tài khoản này (1630), còn đợt đồng bộ thuốc chạy/tạm dừng (1631) hoặc còn phiếu đã gửi chưa có kết quả (1627). Kết nối của chi nhánh đã ngắt được giữ lại (mốc
   * tồn đầu đã gửi...) nhưng không còn trỏ vào tài khoản; nhập tài khoản mới rồi kết nối lại là dùng tiếp. Chỉ SUPER_ADMIN.
   */
  async deleteChainAccount(actor: RequestActor): Promise<void> {
    assertSuperAdmin(actor);
    const chain = await this.accounts.getChainAccount();
    if (!chain) {
      throw new ErrorException({
        code: ErrorCode.DQG_CHAIN_ACCOUNT_MISSING,
        message: 'Chưa có tài khoản CSDL Dược của chuỗi để xoá',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      await lockAdvisoryKeys(tx, ['dqg-account']);
      const active = await tx.branchDqgConnection.findMany({
        where: { accountId: chain.id, disconnectedAt: null },
        select: { branch: { select: { code: true, name: true } } },
        orderBy: { branch: { code: 'asc' } },
      });
      if (active.length > 0) {
        const names = active.map((c) => c.branch.name).join(', ');
        throw new ErrorException({
          code: ErrorCode.DQG_CHAIN_ACCOUNT_IN_USE,
          message: `Còn ${active.length} chi nhánh đang kết nối CSDL Dược bằng tài khoản này (${names}). Ngắt kết nối các chi nhánh trước khi xoá.`,
          details: { branchCount: active.length },
        });
      }
      // Đợt đồng bộ thuốc đang chạy hoặc tạm dừng cần tài khoản này để tải tiếp; xoá thì đợt đó sẽ thất bại khi bấm tiếp tục.
      const openSync = await tx.drugSyncRun.count({ where: { status: { in: OPEN_STATUSES }, parentRunId: null } });
      if (openSync > 0) {
        throw new ErrorException({
          code: ErrorCode.DQG_CHAIN_ACCOUNT_SYNC_OPEN,
          message:
            'Đang có đợt đồng bộ thuốc từ CSDL Dược chạy hoặc tạm dừng. Hãy đợi đợt chạy xong hoặc dừng hẳn đợt đó rồi xoá lại.',
        });
      }
      const inFlight = await tx.dqgSubmission.count({
        where: { status: { in: ['SENDING', 'ACCEPTED'] }, branch: { dqgConnection: { accountId: chain.id } } },
      });
      if (inFlight > 0) {
        throw new ErrorException({
          code: ErrorCode.DQG_CHAIN_ACCOUNT_IN_FLIGHT,
          message: `Còn ${inFlight} phiếu đã gửi nhưng chưa có kết quả từ CSDL Dược. Vào Nhật ký liên thông bấm "Kiểm tra tất cả phiếu đang chờ" rồi xoá lại.`,
        });
      }
      const { count } = await tx.dqgAccount.deleteMany({ where: { id: chain.id } });
      if (count === 0) {
        throw new ErrorException({
          code: ErrorCode.DQG_CHAIN_ACCOUNT_MISSING,
          message: 'Tài khoản CSDL Dược của chuỗi vừa được xoá, hãy tải lại trang',
        });
      }
      // Không ghi tên đăng nhập đầy đủ vào nhật ký.
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'DQG_ACCOUNT.DELETED',
          entityType: 'dqg_accounts',
          entityId: chain.id,
          entityLabel: chain.usernameMasked,
          branchIds: [],
          before: { usernameMasked: chain.usernameMasked },
        },
      ]);
    });
    this.accounts.forgetToken(chain.id);
  }

  /** Đăng nhập thử, không lưu, không cache token. Sai thông tin → 1620; lỗi mạng/5xx → lỗi kết nối CSDL Dược. */
  async testChainAccount(dto: TestDqgChainAccountRequest, actor: RequestActor): Promise<{ ok: true }> {
    assertSuperAdmin(actor);
    let result: 'ok' | 'fail' | 'error' = 'ok';
    try {
      await this.accounts.verifyLogin(dto.username, dto.password);
    } catch (error) {
      // fail = sai thông tin (1620); error = lỗi mạng/5xx (DRUG_SOURCE_UNAVAILABLE) hoặc lỗi khác.
      result = error instanceof ErrorException && error.errorCode === ErrorCode.DQG_LOGIN_FAILED ? 'fail' : 'error';
      throw error;
    } finally {
      // Ghi cả khi thất bại; chỉ tên che, không ghi mật khẩu. Lỗi ghi nhật ký không được thay lỗi gốc của lần kiểm tra.
      try {
        // entityId là UUID bắt buộc: dùng id tài khoản chuỗi, chưa có thì id người gọi.
        const chain = await this.accounts.getChainAccount();
        const currentUsername = chain ? await this.accounts.getChainUsername() : null;
        const usernameMasked = maskUsername(dto.username);
        await this.prisma.$transaction((tx) =>
          this.audit.record(tx, auditActorOf(actor), [
            {
              event: 'DQG_ACCOUNT.LOGIN_TESTED',
              entityType: chain ? 'dqg_accounts' : 'users',
              entityId: chain?.id ?? actor.user.userId,
              entityLabel: usernameMasked,
              branchIds: [],
              after: {
                usernameMasked,
                result,
                matchesCurrent: currentUsername !== null && dto.username === currentUsername,
              },
            },
          ]),
        );
      } catch (auditError) {
        this.logger.warn(`Không ghi được nhật ký kiểm tra đăng nhập CSDL Dược: ${(auditError as Error).message}`);
      }
    }
    return { ok: true };
  }

  /**
   * Tài khoản dùng cho chi nhánh. Chuỗi: tài khoản chuỗi có sẵn (nhập ở Cài đặt), chưa có → 1628. Retail (chỉ chi nhánh
   * đã kết nối retail từ trước): giữ tài khoản retail đang có.
   */
  private async resolveAccount(kind: DqgAccountKind, branchId: string): Promise<DqgAccountView> {
    if (kind === DqgAccountKind.CHAIN) {
      const chain = await this.accounts.getChainAccount();
      if (chain) return chain;
      throw new ErrorException({
        code: ErrorCode.DQG_CHAIN_ACCOUNT_MISSING,
        message: 'Chưa có tài khoản CSDL Dược của chuỗi, vào Cài đặt → Liên thông CSDL Dược để nhập',
      });
    }
    const current = await this.prisma.branchDqgConnection.findUnique({
      where: { branchId },
      select: { accountId: true, connectionType: true },
    });
    const own =
      current?.connectionType === DqgAccountKind.RETAIL && current.accountId
        ? await this.accounts.getById(current.accountId)
        : null;
    if (own) return own;
    throw this.badRequest('Hệ thống chỉ hỗ trợ kết nối kiểu chuỗi nhà thuốc');
  }

  /** Mọi chi nhánh chưa xoá (hoặc đúng một chi nhánh) kèm trạng thái kết nối, chưa tính `needs_mapping`. */
  private async items(branchId?: string): Promise<DqgBranchConnectionDto[]> {
    const branches = await this.prisma.branch.findMany({
      where: { isDeleted: false, ...(branchId ? { id: branchId } : {}) },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        dqgConnection: { include: { account: { select: ACCOUNT_SELECT } } },
      },
    });
    const connectedIds = branches.filter((b) => b.dqgConnection && !b.dqgConnection.disconnectedAt).map((b) => b.id);
    const [counts, latest] = connectedIds.length
      ? await Promise.all([
          this.prisma.dqgSubmission.groupBy({
            by: ['branchId'],
            where: { branchId: { in: connectedIds }, status: { in: [...DQG_FAILED_STATUSES] } },
            _count: { _all: true },
          }),
          this.prisma.dqgSubmission.findMany({
            where: {
              branchId: { in: connectedIds },
              status: { in: [...DQG_FAILED_STATUSES] },
              lastError: { not: null },
            },
            orderBy: { updatedAt: 'desc' },
            distinct: ['branchId'],
            select: { branchId: true, lastError: true },
          }),
        ])
      : [[], []];
    // Tồn đầu chỉ khai 1 lần: chi nhánh đã có phiếu/đã gửi thì 0; còn lại đếm bằng một truy vấn chung.
    const openingCandidates = branches.filter((b) => !b.dqgConnection?.openingSentAt);
    const hasOpeningRows = openingCandidates.length
      ? await this.prisma.dqgSubmission.findMany({
          where: { branchId: { in: openingCandidates.map((b) => b.id) }, slot: OPENING_SLOT },
          select: { branchId: true },
        })
      : [];
    const hasOpening = new Set(hasOpeningRows.map((row) => row.branchId));
    const now = new Date();
    const openingLotCount = await this.builder.countOpeningLines(
      openingCandidates
        .filter((b) => !hasOpening.has(b.id))
        .map((b) => ({ id: b.id, code: b.id, connectedAt: b.dqgConnection?.connectedAt ?? now })),
    );
    const errorCount = new Map(counts.map((row) => [row.branchId, row._count._all]));
    const submissionError = new Map(latest.map((row) => [row.branchId, row.lastError]));

    return branches.map((branch): DqgBranchConnectionDto => {
      const conn = branch.dqgConnection;
      // Kết nối đang bật mà không còn tài khoản (tài khoản đã bị xoá) cũng coi như chưa kết nối.
      if (!conn || conn.disconnectedAt || !conn.account) {
        return {
          branchId: branch.id,
          branchName: branch.name,
          status: 'not_connected',
          connectionType: null,
          usernameMasked: null,
          storeId: null,
          practiceLicenseCode: null,
          connectedAt: null,
          lastError: null,
          errorCount: 0,
          openingLotCount: openingLotCount.get(branch.id) ?? 0,
        };
      }
      const failed = errorCount.get(branch.id) ?? 0;
      const loginFailed = conn.account.status === DqgAccountStatus.LOGIN_FAILED;
      const syncError = loginFailed || !!conn.lastError || failed > 0;
      const lastError = syncError
        ? ((loginFailed ? conn.account.lastLoginError : null) ??
          conn.lastError ??
          submissionError.get(branch.id) ??
          (loginFailed ? 'Đăng nhập CSDL Dược thất bại' : null))
        : null;
      return {
        branchId: branch.id,
        branchName: branch.name,
        status: syncError ? 'sync_error' : 'connected',
        connectionType: conn.connectionType === DqgAccountKind.CHAIN ? 'chain' : 'retail',
        usernameMasked: maskUsername(conn.account.username),
        storeId: conn.storeId,
        practiceLicenseCode: conn.practiceLicenseCode,
        connectedAt: conn.connectedAt.toISOString(),
        lastError,
        errorCount: failed,
        openingLotCount: openingLotCount.get(branch.id) ?? 0,
      };
    });
  }

  private withMapping(status: DqgConnectionStatus, unmappedDrugCount: number): DqgConnectionStatus {
    return status === 'connected' && unmappedDrugCount > 0 ? 'needs_mapping' : status;
  }

  /** Hàng thuốc chưa dùng được cho liên thông: thiếu thuốc DQG, hoặc đơn vị cơ bản chưa có mã thuộc quy cách đóng gói. */
  async countUnmappedDrugs(): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
      SELECT COUNT(*)::int AS "count"
      FROM "products" p
      LEFT JOIN "drugs" d ON d."id" = p."drugId"
      WHERE p."isDeleted" = false AND p."type" = 'DRUG'
        AND (d."id" IS NULL OR d."source" <> 'DQG' OR NOT EXISTS (
          SELECT 1 FROM "product_units" pu
          JOIN "units" u ON u."id" = pu."unitId"
          JOIN "drug_packagings" dp ON dp."drugId" = d."id"
            AND dp."nationalUnitCode" = COALESCE(pu."nationalUnitCode", u."nationalUnitCode")
          WHERE pu."productId" = p."id" AND pu."isBaseUnit" = true AND pu."isDeleted" = false))`);
    return row?.count ?? 0;
  }

  private auditView(conn: {
    connectionType: DqgAccountKind;
    practiceLicenseCode: string;
    storeId: string | null;
    disconnectedAt?: Date | null;
  }) {
    return {
      connectionType: conn.connectionType,
      practiceLicenseCode: conn.practiceLicenseCode,
      storeId: conn.storeId,
      disconnectedAt: conn.disconnectedAt?.toISOString() ?? null,
    };
  }

  private badRequest(message: string) {
    return new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message });
  }
}
