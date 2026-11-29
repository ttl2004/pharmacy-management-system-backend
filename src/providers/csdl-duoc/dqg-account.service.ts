import { Injectable } from '@nestjs/common';
import { DqgAccountKind, DqgAccountStatus, Prisma } from '@prisma/client';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { CsdlDuocHttpClient, CsdlDuocLoginError } from './csdl-duoc-http.client';
import { DqgCryptoService } from './dqg-crypto.service';

/** Chỉ chọn các cột không nhạy cảm: `passwordEnc` không bao giờ rời khỏi service này. */
const VIEW_SELECT = {
  id: true,
  kind: true,
  username: true,
  status: true,
  lastLoginAt: true,
  lastLoginError: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.DqgAccountSelect;

type AccountRow = Prisma.DqgAccountGetPayload<{ select: typeof VIEW_SELECT }>;

export interface DqgAccountView extends AccountRow {
  /** Tên đăng nhập che giữa, dùng khi trả cho FE. */
  usernameMasked: string;
}

const ERROR_MAX = 500;

/** Che phần giữa tên đăng nhập: `0865701903` -> `08******03`. */
export function maskUsername(username: string): string {
  if (username.length <= 4) return '*'.repeat(username.length);
  return `${username.slice(0, 2)}${'*'.repeat(username.length - 4)}${username.slice(-2)}`;
}

/** Tài khoản đăng nhập CSDL Dược: lưu mật khẩu mã hoá, chỉ lưu sau khi đăng nhập thử thành công, không trả mật khẩu. */
@Injectable()
export class DqgAccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly http: CsdlDuocHttpClient,
    private readonly crypto: DqgCryptoService,
  ) {}

  /**
   * Tạo hoặc cập nhật tài khoản sau khi đăng nhập thử thành công. CHAIN tối đa 1 tài khoản (khác tên đăng nhập → lỗi,
   * cùng tên → cập nhật mật khẩu); RETAIL khớp theo tên đăng nhập.
   */
  async upsert(kind: DqgAccountKind, username: string, password: string, actorId: string): Promise<DqgAccountView> {
    await this.verifyLogin(username, password);
    const passwordEnc = this.crypto.encrypt(password);
    const now = new Date();
    const loginOk = { status: DqgAccountStatus.ACTIVE, lastLoginAt: now, lastLoginError: null };

    const account = await this.prisma.$transaction(async (tx) => {
      await lockAdvisoryKeys(tx, ['dqg-account']);
      const existing =
        kind === DqgAccountKind.CHAIN
          ? await tx.dqgAccount.findFirst({ where: { kind }, select: { id: true, username: true } })
          : await tx.dqgAccount.findUnique({ where: { username }, select: { id: true, username: true } });
      if (existing && existing.username !== username) {
        throw new ErrorException({
          code: ErrorCode.DQG_CHAIN_ACCOUNT_EXISTS,
          message: 'Đã có tài khoản chuỗi, chỉ đổi được mật khẩu',
        });
      }
      if (!existing) {
        return tx.dqgAccount.create({
          data: { kind, username, passwordEnc, ...loginOk, createdBy: actorId },
          select: VIEW_SELECT,
        });
      }
      return tx.dqgAccount.update({
        where: { id: existing.id },
        data: { passwordEnc, ...loginOk, updatedAt: now, updatedBy: actorId },
        select: VIEW_SELECT,
      });
    });
    this.http.invalidateToken(account.id);
    return this.toView(account);
  }

  /** Đổi mật khẩu: đăng nhập thử bằng mật khẩu mới rồi mới lưu; đưa tài khoản về `ACTIVE`. */
  async changePassword(accountId: string, password: string, actorId: string): Promise<DqgAccountView> {
    const current = await this.prisma.dqgAccount.findUnique({ where: { id: accountId }, select: { username: true } });
    if (!current)
      throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Tài khoản CSDL Dược không tồn tại' });
    await this.verifyLogin(current.username, password);
    const now = new Date();
    const account = await this.prisma.dqgAccount.update({
      where: { id: accountId },
      data: {
        passwordEnc: this.crypto.encrypt(password),
        status: DqgAccountStatus.ACTIVE,
        lastLoginAt: now,
        lastLoginError: null,
        updatedAt: now,
        updatedBy: actorId,
      },
      select: VIEW_SELECT,
    });
    this.http.invalidateToken(accountId);
    return this.toView(account);
  }

  /** Tài khoản chuỗi (null nếu chưa có). */
  async getChainAccount(): Promise<DqgAccountView | null> {
    const account = await this.prisma.dqgAccount.findFirst({
      where: { kind: DqgAccountKind.CHAIN },
      select: VIEW_SELECT,
    });
    return account && this.toView(account);
  }

  async getById(accountId: string): Promise<DqgAccountView | null> {
    const account = await this.prisma.dqgAccount.findUnique({ where: { id: accountId }, select: VIEW_SELECT });
    return account && this.toView(account);
  }

  /** Đánh dấu tài khoản không đăng nhập được (lý do nguyên văn); bên gửi phiếu dừng gửi cho tới khi đổi mật khẩu. */
  async markLoginFailed(accountId: string, error: string): Promise<void> {
    await this.prisma.dqgAccount.update({
      where: { id: accountId },
      data: { status: DqgAccountStatus.LOGIN_FAILED, lastLoginError: error.slice(0, ERROR_MAX), updatedAt: new Date() },
    });
    this.http.invalidateToken(accountId);
  }

  /** Đăng nhập thử; sai tài khoản/mật khẩu thành `DQG_LOGIN_FAILED`, lỗi tạm thời giữ nguyên (`DRUG_SOURCE_UNAVAILABLE`). */
  private async verifyLogin(username: string, password: string): Promise<void> {
    try {
      await this.http.testLogin(username, password);
    } catch (error) {
      if (error instanceof CsdlDuocLoginError) {
        throw new ErrorException({
          code: ErrorCode.DQG_LOGIN_FAILED,
          message: 'Đăng nhập CSDL Dược thất bại, kiểm tra tên đăng nhập và mật khẩu',
        });
      }
      throw error;
    }
  }

  private toView(account: AccountRow): DqgAccountView {
    return { ...account, usernameMasked: maskUsername(account.username) };
  }
}
