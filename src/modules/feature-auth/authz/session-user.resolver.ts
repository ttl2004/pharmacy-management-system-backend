import { Injectable } from '@nestjs/common';
import { SessionRevokeReason, UserStatus } from '@prisma/client';
import { AuthRole } from 'src/common/types/common.enum';
import { ErrorCode } from 'src/common/types/error-code';
import { UserRepository } from '../user/repositories/user.repository';
import { authError, sessionRevokedError } from './auth.error';
import { SessionStore } from './session.store';
import type { JwtUser } from './types/authz.types';

/**
 * Từ (userId, sid) ra người dùng đang đăng nhập: kiểm phiên còn hiệu lực rồi đọc vai trò, chi nhánh từ DB.
 * Dùng chung cho access token (AuthzStrategy) và vé công cụ của trợ lý, để thu hồi phiên có tác dụng với cả hai.
 */
@Injectable()
export class SessionUserResolver {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionStore,
  ) {}

  async resolve(userId: string, sid: string): Promise<JwtUser> {
    if (!(await this.sessions.isActive(sid))) {
      // Chỉ tra lý do ở nhánh từ chối: đường thành công của `isActive` không thêm truy vấn nào.
      const revocation = await this.sessions.revocationOf(sid);
      // Không có dòng nào đã thu hồi = phiên hết hạn tự nhiên (hoặc đã bị dọn): báo TOKEN_EXPIRED như AT hết hạn, không
      // báo nhầm "bị thu hồi". FE gặp 1301 thì thử refresh một lần; RT cũng hết hạn nên nhận 1301/1300 rồi kết thúc phiên.
      if (!revocation) throw authError(ErrorCode.TOKEN_EXPIRED);
      throw sessionRevokedError(revocation.reason);
    }
    const user = await this.users.findByIdWithRole(userId);
    if (!user || user.status !== UserStatus.ACTIVE) throw sessionRevokedError(SessionRevokeReason.USER_INACTIVE);
    return {
      userId: user.id,
      sid,
      email: user.email,
      // Đọc vai trò từ DB chứ không tin token: đổi vai trò có hiệu lực ngay ở request kế tiếp,
      // không phải chờ access token hết hạn và không cần thu hồi phiên.
      role: user.role.code as AuthRole,
      // Cùng lý do với `role`: chi nhánh đọc từ DB để đổi chi nhánh có hiệu lực ngay.
      branchId: user.branchId,
      roleLevel: user.role.level,
    };
  }
}
