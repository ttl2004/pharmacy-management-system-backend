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

/** Trùng tên đăng nhập với tài khoản khác (kể cả retail cũ) → 1621 thay vì 500. */
function rethrowUsernameTaken(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    throw new ErrorException({
      code: ErrorCode.DQG_CHAIN_ACCOUNT_EXISTS,
      message: 'Tên đăng nhập này đã được dùng cho một kết nối khác',
    });
  }
  throw error;
}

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
  async upsert(
    kind: DqgAccountKind,
    username: string,
    password: string,
    actorId: string,
  ): Promise<{ account: DqgAccountView; created: boolean }> {
    await this.verifyLogin(username, password);
    const passwordEnc = this.crypto.encrypt(password);
    const now = new Date();
    const loginOk = { status: DqgAccountStatus.ACTIVE, lastLoginAt: now, lastLoginError: null };

    let created = false;
    const account = await this.prisma
      .$transaction(async (tx) => {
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
          created = true;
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
      })
      .catch(rethrowUsernameTaken);
    this.http.invalidateToken(account.id);
    return { account: this.toView(account), created };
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

  /**
   * Đổi tên đăng nhập + mật khẩu tài khoản chuỗi, cập nhật tại chỗ (giữ nguyên `id` nên các kết nối chi nhánh không phải
   * sửa). Chặn khi còn phiếu SENDING/ACCEPTED của các chi nhánh dùng tài khoản. Race với người bấm Gửi đúng lúc đổi là
   * hiếm (gửi do người bấm, không tự động) nên chấp nhận.
   */
  async changeChainUsername(
    accountId: string,
    username: string,
    password: string,
    actorId: string,
  ): Promise<DqgAccountView> {
    await this.verifyLogin(username, password);
    const passwordEnc = this.crypto.encrypt(password);
    const now = new Date();
    const account = await this.prisma
      .$transaction(async (tx) => {
        await lockAdvisoryKeys(tx, ['dqg-account']);
        const duplicate = await tx.dqgAccount.findFirst({
          where: { username, id: { not: accountId } },
          select: { id: true },
        });
        if (duplicate) {
          throw new ErrorException({
            code: ErrorCode.DQG_CHAIN_ACCOUNT_EXISTS,
            message: 'Tên đăng nhập này đã được dùng cho một kết nối khác',
          });
        }
        const inFlight = await tx.dqgSubmission.count({
          where: { status: { in: ['SENDING', 'ACCEPTED'] }, branch: { dqgConnection: { accountId } } },
        });
        if (inFlight > 0) {
          throw new ErrorException({
            code: ErrorCode.DQG_CHAIN_ACCOUNT_IN_FLIGHT,
            message: `Còn ${inFlight} phiếu đã gửi nhưng chưa có kết quả từ CSDL Dược. Vào Nhật ký liên thông bấm "Kiểm tra tất cả phiếu đang chờ" rồi đổi lại.`,
          });
        }
        return tx.dqgAccount.update({
          where: { id: accountId },
          data: {
            username,
            passwordEnc,
            status: DqgAccountStatus.ACTIVE,
            lastLoginAt: now,
            lastLoginError: null,
            updatedAt: now,
            updatedBy: actorId,
          },
          select: VIEW_SELECT,
        });
      })
      .catch(rethrowUsernameTaken);
    this.http.invalidateToken(accountId);
    return this.toView(account);
  }

  /** Tên đăng nhập đầy đủ của tài khoản chuỗi, chỉ dùng nội bộ để so sánh (không đưa ra API). */
  async getChainUsername(): Promise<string | null> {
    const row = await this.prisma.dqgAccount.findFirst({
      where: { kind: DqgAccountKind.CHAIN },
      select: { username: true },
    });
    return row?.username ?? null;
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

  /**
   * Kiểm tra nhanh tài khoản chuỗi + kết nối tới CSDL Dược trước khi bắt đầu đồng bộ (không thử lại, chờ tối đa ~15 giây):
   * chưa có tài khoản → 1640; bị từ chối đăng nhập → 1620; mất kết nối → DRUG_SOURCE_UNAVAILABLE (1607).
   */
  async assertChainReachable(): Promise<void> {
    const chain = await this.getChainAccount();
    if (!chain) {
      throw new ErrorException({
        code: ErrorCode.DQG_ACCOUNT_NOT_CONFIGURED,
        message: 'Chưa có tài khoản chuỗi CSDL Dược: kết nối tài khoản ở màn Kết nối CSDL Dược trước khi đồng bộ',
      });
    }
    try {
      await this.http.checkStoredAccount(chain.id);
    } catch (error) {
      if (error instanceof CsdlDuocLoginError) {
        throw new ErrorException({
          code: ErrorCode.DQG_LOGIN_FAILED,
          message:
            'CSDL Dược từ chối đăng nhập bằng tài khoản đã lưu. Cập nhật tài khoản ở Cài đặt → Liên thông CSDL Dược rồi thử lại.',
        });
      }
      throw error;
    }
  }

  /** Quên token đã cache của tài khoản (sau khi xoá tài khoản). */
  forgetToken(accountId: string): void {
    this.http.invalidateToken(accountId);
  }

  /** Đăng nhập thử; sai tài khoản/mật khẩu thành `DQG_LOGIN_FAILED`, lỗi tạm thời giữ nguyên (`DRUG_SOURCE_UNAVAILABLE`). */
  async verifyLogin(username: string, password: string): Promise<void> {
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
