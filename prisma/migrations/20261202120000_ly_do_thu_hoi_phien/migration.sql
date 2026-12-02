-- Đa phiên đăng nhập: ghi lý do thu hồi từng phiên để máy bị đăng xuất biết vì sao (quá 5 thiết bị, đổi mật khẩu...).
-- Cột nullable: phiên còn sống và dữ liệu cũ giữ NULL.
CREATE TYPE "SessionRevokeReason" AS ENUM ('LOGOUT', 'LOGOUT_ALL', 'SESSION_LIMIT', 'RELOGIN', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'REVOKED_BY_USER', 'USER_INACTIVE', 'ADMIN');

ALTER TABLE "refresh_tokens" ADD COLUMN "revokeReason" "SessionRevokeReason";
