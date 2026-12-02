import { UserStatus } from '@prisma/client';
import { ErrorCode } from 'src/common/types/error-code';
import { AuthzStrategy } from './auth.strategy';

const CN1 = '11111111-1111-4111-8111-111111111111';
const payload = { sub: 'user-1', role: 'SALES_STAFF', sid: 'sid-1', jti: 'jti-1', iat: 1, exp: 2 };

/** Strategy có phiên luôn còn hiệu lực, và bản ghi `users` đọc ra là `user`. */
function makeStrategy(user: unknown) {
  const config = { secret: 'x'.repeat(32) } as never;
  const users = { findByIdWithRole: jest.fn().mockResolvedValue(user) } as never;
  const sessions = { isActive: jest.fn().mockResolvedValue(true) } as never;
  return new AuthzStrategy(config, users, sessions);
}

describe('AuthzStrategy.validate — chi nhánh của người gọi', () => {
  it('lấy branchId từ bản ghi users chứ không từ token', async () => {
    const strategy = makeStrategy({
      id: 'user-1',
      email: null,
      status: UserStatus.ACTIVE,
      branchId: CN1,
      role: { code: 'SALES_STAFF', level: 40 },
    });

    await expect(strategy.validate(payload as never)).resolves.toEqual({
      userId: 'user-1',
      sid: 'sid-1',
      email: null,
      role: 'SALES_STAFF',
      branchId: CN1,
      roleLevel: 40,
    });
  });

  it('vai trò không gắn chi nhánh nhận branchId null', async () => {
    const strategy = makeStrategy({
      id: 'user-1',
      email: 'admin@pos-ndm.local',
      status: UserStatus.ACTIVE,
      branchId: null,
      role: { code: 'ADMIN', level: 80 },
    });

    await expect(strategy.validate(payload as never)).resolves.toMatchObject({
      role: 'ADMIN',
      branchId: null,
      roleLevel: 80,
    });
  });
});

describe('AuthzStrategy.validate — phiên bị thu hồi trả kèm lý do', () => {
  const ACTIVE_USER = {
    id: 'user-1',
    email: null,
    status: UserStatus.ACTIVE,
    branchId: null,
    role: { code: 'SALES_STAFF', level: 40 },
  };
  const bodyOf = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (error: { getStatus: () => number; getResponse: () => Record<string, unknown> }) => ({
        status: error.getStatus(),
        ...error.getResponse(),
      }),
    );
  /** `revocation` undefined = không có dòng nào đã thu hồi (hết hạn tự nhiên / đã dọn). */
  function make(active: boolean, reason?: string | null, user: unknown = ACTIVE_USER) {
    const sessions = {
      isActive: jest.fn().mockResolvedValue(active),
      revocationOf: jest.fn().mockResolvedValue(reason === undefined ? null : { reason }),
    };
    const users = { findByIdWithRole: jest.fn().mockResolvedValue(user) };
    const strategy = new AuthzStrategy({ secret: 'x'.repeat(32) } as never, users as never, sessions as never);
    return { strategy, sessions };
  }

  it('phiên còn sống: KHÔNG tra lý do (không thêm truy vấn ở đường thành công)', async () => {
    const { strategy, sessions } = make(true);
    await strategy.validate(payload as never);
    expect(sessions.revocationOf).not.toHaveBeenCalled();
  });

  it('bị đăng xuất từ thiết bị khác → 1303 kèm details.reason REVOKED_BY_USER', async () => {
    const { strategy, sessions } = make(false, 'REVOKED_BY_USER');
    expect(await bodyOf(strategy.validate(payload as never))).toEqual({
      status: 401,
      code: ErrorCode.SESSION_REVOKED,
      message: 'Thiết bị này đã bị đăng xuất từ thiết bị khác',
      details: { reason: 'REVOKED_BY_USER' },
    });
    expect(sessions.revocationOf).toHaveBeenCalledWith('sid-1');
  });

  it('đổi mật khẩu → câu PASSWORD_CHANGED', async () => {
    const { strategy } = make(false, 'PASSWORD_CHANGED');
    expect(await bodyOf(strategy.validate(payload as never))).toMatchObject({
      message: 'Mật khẩu đã được đổi, vui lòng đăng nhập lại',
      details: { reason: 'PASSWORD_CHANGED' },
    });
  });

  it('phiên hết hạn tự nhiên (không có dòng thu hồi) → TOKEN_EXPIRED 1301, không báo "bị thu hồi"', async () => {
    const { strategy } = make(false);
    expect(await bodyOf(strategy.validate(payload as never))).toEqual({
      status: 401,
      code: ErrorCode.TOKEN_EXPIRED,
      message: 'Token đã hết hạn',
    });
  });

  it('đã thu hồi nhưng không biết lý do (dữ liệu cũ) → 1303 body cũ, không có details', async () => {
    const { strategy } = make(false, null);
    expect(await bodyOf(strategy.validate(payload as never))).toEqual({
      status: 401,
      code: ErrorCode.SESSION_REVOKED,
      message: 'Phiên đăng nhập đã bị thu hồi',
    });
  });

  it('phiên sống nhưng user bị khoá → lý do USER_INACTIVE', async () => {
    const { strategy } = make(true, undefined, { ...ACTIVE_USER, status: UserStatus.LOCKED });
    expect(await bodyOf(strategy.validate(payload as never))).toMatchObject({
      code: ErrorCode.SESSION_REVOKED,
      details: { reason: 'USER_INACTIVE' },
    });
  });
});
