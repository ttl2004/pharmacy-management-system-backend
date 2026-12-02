import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { SessionRevokeReason } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestContext } from 'src/common/decorators/request-context';
import { SecurityEventService } from 'src/providers/security-event/security-event.service';
import { isStaffRole } from '../permission/staff-role';
import { SessionTransactions } from './session.store';
import { ErrorCode } from 'src/common/types/error-code';
import { authError } from './auth.error';
import { JwtUser } from './types/authz.types';
import { ChangePasswordRequest } from './dtos/password.request';

@Injectable()
export class PasswordService {
  private readonly logger = new Logger(PasswordService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly transactions: SessionTransactions,
    private readonly security: SecurityEventService,
  ) {}

  async change(user: JwtUser, dto: ChangePasswordRequest, ctx: RequestContext) {
    const staff = isStaffRole(user.role);
    const event = (type: 'AUTH.PASSWORD_CHANGED' | 'AUTH.PASSWORD_CHANGE_FAILED') => [
      { type, actorId: user.userId, actorRoleCode: user.role, sessionId: user.sid, context: ctx },
    ];
    const credentials = await this.prisma.auth.findFirst({ where: { userId: user.userId, isDeleted: false } });
    if (!credentials || !(await bcrypt.compare(dto.currentPassword, credentials.password))) {
      if (staff) {
        // Lỗi ghi audit không được đổi kết quả trả về cho client.
        await this.security
          .record(event('AUTH.PASSWORD_CHANGE_FAILED'))
          .catch((error: unknown) =>
            this.logger.error(
              'Không ghi được AUTH.PASSWORD_CHANGE_FAILED',
              error instanceof Error ? error.stack : String(error),
            ),
          );
      }
      throw authError(ErrorCode.LOGIN_INVALID);
    }
    const hash = await this.hash(dto.newPassword);
    // Khoá theo người dùng: không lần đăng nhập nào chen giữa lúc đổi mật khẩu và lúc thu hồi mọi phiên.
    await this.transactions.forUser(user.userId, async (tx) => {
      const active = await tx.refreshToken.findFirst({
        where: { sid: user.sid, userId: user.userId, revokedAt: null, expiresAt: { gt: new Date() } },
      });
      if (!active) throw authError(ErrorCode.SESSION_REVOKED);
      const updated = await tx.auth.updateMany({
        where: { id: credentials.id, password: credentials.password },
        data: { password: hash, lastChangedPasswordAt: new Date(), updatedAt: new Date() },
      });
      if (updated.count !== 1) throw authError(ErrorCode.LOGIN_INVALID);
      // Thu hồi MỌI phiên (mọi thiết bị, kể cả phiên đang gọi): thiết bị nào cũng phải đăng nhập lại bằng mật khẩu mới.
      await tx.refreshToken.updateMany({
        where: { userId: user.userId, revokedAt: null },
        data: { revokedAt: new Date(), revokeReason: SessionRevokeReason.PASSWORD_CHANGED },
      });
      if (staff) await this.security.record(event('AUTH.PASSWORD_CHANGED'), tx);
    });
  }

  // Chỉ dùng nội bộ. Luồng khôi phục sau này phải xác minh bằng chứng khôi phục dùng một lần
  // (hoặc quyền của quản trị viên) TRƯỚC khi gọi phương thức này.
  // Không mở trực tiếp phương thức này thành endpoint HTTP không yêu cầu xác thực.
  async resetPassword(userId: string, newPassword: string) {
    const hash = await this.hash(newPassword);
    await this.transactions.forUser(userId, async (tx) => {
      const updated = await tx.auth.updateMany({
        where: { userId, isDeleted: false },
        data: { password: hash, lastChangedPasswordAt: new Date(), updatedAt: new Date() },
      });
      if (!updated.count) throw authError(ErrorCode.LOGIN_INVALID);
      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(), revokeReason: SessionRevokeReason.PASSWORD_RESET },
      });
    });
  }

  private async hash(password: string) {
    // bcrypt cắt dữ liệu đầu vào vượt quá 72 byte, kể cả ký tự được mã hóa bằng nhiều byte.
    if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
      throw new BadRequestException('Mật khẩu phải có ít nhất 8 ký tự và tối đa 72 byte UTF-8');
    }
    return bcrypt.hash(password, 10);
  }
}
