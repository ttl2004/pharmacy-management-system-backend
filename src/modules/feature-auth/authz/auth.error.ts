import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { SessionRevokeReason } from '@prisma/client';
import { ErrorCode } from 'src/common/types/error-code';
import { MAX_SESSIONS_PER_USER } from './auth.config';

export type AuthErrorCode =
  | ErrorCode.LOGIN_INVALID
  | ErrorCode.INVALID_TOKEN
  | ErrorCode.TOKEN_EXPIRED
  | ErrorCode.TOKEN_REUSED
  | ErrorCode.SESSION_REVOKED;

const authMessages: Record<AuthErrorCode, string> = {
  [ErrorCode.LOGIN_INVALID]: 'Thông tin đăng nhập không chính xác',
  [ErrorCode.INVALID_TOKEN]: 'Token không hợp lệ hoặc không được cung cấp',
  [ErrorCode.TOKEN_EXPIRED]: 'Token đã hết hạn',
  [ErrorCode.TOKEN_REUSED]: 'Refresh token đã bị dùng lại; phiên đăng nhập đã bị thu hồi',
  [ErrorCode.SESSION_REVOKED]: 'Phiên đăng nhập đã bị thu hồi',
};

/** Câu báo cho máy bị đăng xuất, theo lý do thu hồi phiên. */
export const sessionRevokedMessages: Record<SessionRevokeReason, string> = {
  [SessionRevokeReason.LOGOUT]: 'Phiên đăng nhập đã đăng xuất',
  [SessionRevokeReason.LOGOUT_ALL]: 'Tài khoản đã đăng xuất khỏi tất cả thiết bị',
  [SessionRevokeReason.SESSION_LIMIT]: `Bạn đã bị đăng xuất vì tài khoản đăng nhập quá ${MAX_SESSIONS_PER_USER} thiết bị`,
  [SessionRevokeReason.RELOGIN]: 'Phiên cũ đã được thay bằng lần đăng nhập mới trên trình duyệt này',
  [SessionRevokeReason.PASSWORD_CHANGED]: 'Mật khẩu đã được đổi, vui lòng đăng nhập lại',
  [SessionRevokeReason.PASSWORD_RESET]: 'Mật khẩu đã được quản trị viên đặt lại, vui lòng đăng nhập lại',
  [SessionRevokeReason.REVOKED_BY_USER]: 'Thiết bị này đã bị đăng xuất từ thiết bị khác',
  [SessionRevokeReason.USER_INACTIVE]: 'Tài khoản đã bị khoá hoặc ngừng hoạt động',
  [SessionRevokeReason.ADMIN]: 'Phiên đăng nhập đã bị quản trị viên thu hồi',
};

export function authError(code: AuthErrorCode) {
  return new UnauthorizedException({ code, message: authMessages[code] });
}

/**
 * SESSION_REVOKED (1303) kèm lý do: `details.reason` để FE hiển thị đúng câu. Không biết lý do (phiên đã bị dọn, dữ
 * liệu trước khi có cột `revokeReason`) thì trả đúng body cũ, không có `details`.
 */
export function sessionRevokedError(reason: SessionRevokeReason | null | undefined) {
  if (!reason) return authError(ErrorCode.SESSION_REVOKED);
  return new UnauthorizedException({
    code: ErrorCode.SESSION_REVOKED,
    message: sessionRevokedMessages[reason],
    details: { reason },
  });
}

/** Mã lỗi riêng (`code`) mà exception do các hàm trong file này tạo ra mang theo. */
function codeOf(error: unknown): number | undefined {
  if (!(error instanceof UnauthorizedException || error instanceof NotFoundException)) return undefined;
  const body = error.getResponse();
  const code = typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
  return typeof code === 'number' ? code : undefined;
}

/** RT bị từ chối hẳn (không có / sai, hết hạn, phiên đã thu hồi): cookie refresh trên máy đó không còn dùng được. */
const REFRESH_REJECTED_CODES: readonly number[] = [
  ErrorCode.INVALID_TOKEN,
  ErrorCode.TOKEN_EXPIRED,
  ErrorCode.SESSION_REVOKED,
];

/**
 * Lỗi `refresh` có nghĩa cookie refresh đã hỏng vĩnh viễn không. Chỉ xét exception do `authError`/
 * `sessionRevokedError` tạo (401 mang `code`); lỗi khác (DB, 500...) là lỗi tạm thời, giữ cookie để thử lại.
 */
export function isRefreshRejected(error: unknown): boolean {
  const code = codeOf(error);
  return error instanceof UnauthorizedException && code !== undefined && REFRESH_REJECTED_CODES.includes(code);
}

/** 404 chung cho phiên không thuộc người gọi / đã thu hồi / đã hết hạn — không lộ sid của người khác có tồn tại. */
export function sessionNotFoundError() {
  return new NotFoundException({ code: ErrorCode.SESSION_NOT_FOUND, message: 'Không tìm thấy phiên đăng nhập' });
}

export function isSessionNotFound(error: unknown): boolean {
  return codeOf(error) === ErrorCode.SESSION_NOT_FOUND;
}
