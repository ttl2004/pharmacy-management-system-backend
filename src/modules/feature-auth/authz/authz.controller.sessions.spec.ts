import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { AuthzGuard } from './guards/auth.guard';
import { AuthzController } from './authz.controller';
import { SessionSidParams } from './dtos/session.request';
import { NotFoundException } from '@nestjs/common';
import { sessionNotFoundError } from './auth.error';

const CONFIG = {
  cookieName: 'refreshToken',
  cookieOptions: { httpOnly: true, secure: false, sameSite: 'strict', path: '/' },
  refreshTtl: 3600,
  refreshInBody: false,
};
const ME = { userId: 'u1', sid: 's-hien-tai', role: 'SALES_STAFF' };

function make(refreshInBody = false) {
  const auth = {
    revokeSession: jest.fn(),
    listSessions: jest.fn().mockResolvedValue([]),
    login: jest.fn().mockResolvedValue({ accessToken: 'a', refreshToken: 'r' }),
  };
  const controller = new AuthzController(auth as never, { ...CONFIG, refreshInBody } as never, {} as never);
  const reply = { clearCookie: jest.fn(), setCookie: jest.fn(), header: jest.fn() };
  return { controller, auth, reply };
}
const req = (cookies: Record<string, string> = {}) => ({ cookies, headers: {}, ip: '1.1.1.1', id: 'r1' }) as never;

describe('AuthzController — quản lý phiên', () => {
  it('GET /auth/sessions và DELETE /auth/sessions/:sid cần đăng nhập (AuthzGuard đứng đầu)', () => {
    /* eslint-disable @typescript-eslint/unbound-method -- chỉ đọc metadata của decorator */
    const guardsOf = (handler: unknown) => Reflect.getMetadata(GUARDS_METADATA, handler as object) as unknown[];
    expect(guardsOf(AuthzController.prototype.listSessions)[0]).toBe(AuthzGuard);
    expect(guardsOf(AuthzController.prototype.revokeSession)[0]).toBe(AuthzGuard);
    /* eslint-enable @typescript-eslint/unbound-method */
  });

  it('xoá phiên hiện tại → xoá cookie refresh như logout', async () => {
    const { controller, auth, reply } = make();
    auth.revokeSession.mockResolvedValue(true);
    await expect(controller.revokeSession(ME as never, { sid: 's-hien-tai' }, req(), reply as never)).resolves.toEqual({
      success: true,
    });
    expect(reply.clearCookie).toHaveBeenCalledWith('refreshToken', CONFIG.cookieOptions);
  });

  it('phiên hiện tại đã bị thu hồi xen giữa → vẫn 404 nhưng xoá cookie refresh', async () => {
    const { controller, auth, reply } = make();
    auth.revokeSession.mockRejectedValue(sessionNotFoundError());
    await expect(controller.revokeSession(ME as never, { sid: 's-hien-tai' }, req(), reply as never)).rejects.toThrow(
      NotFoundException,
    );
    expect(reply.clearCookie).toHaveBeenCalledWith('refreshToken', CONFIG.cookieOptions);
  });

  it('phiên thiết bị khác không tìm thấy → 404, giữ cookie; phiên hiện tại lỗi DB → giữ cookie', async () => {
    const other = make();
    other.auth.revokeSession.mockRejectedValue(sessionNotFoundError());
    await expect(
      other.controller.revokeSession(ME as never, { sid: 's-khac' }, req(), other.reply as never),
    ).rejects.toThrow(NotFoundException);
    expect(other.reply.clearCookie).not.toHaveBeenCalled();
    const db = make();
    db.auth.revokeSession.mockRejectedValue(new Error('db down'));
    await expect(
      db.controller.revokeSession(ME as never, { sid: 's-hien-tai' }, req(), db.reply as never),
    ).rejects.toThrow('db down');
    expect(db.reply.clearCookie).not.toHaveBeenCalled();
  });

  it('xoá phiên thiết bị khác → giữ cookie của máy đang gọi', async () => {
    const { controller, auth, reply } = make();
    auth.revokeSession.mockResolvedValue(false);
    await controller.revokeSession(ME as never, { sid: 's-khac' }, req(), reply as never);
    expect(auth.revokeSession).toHaveBeenCalledWith(ME, 's-khac', expect.anything());
    expect(reply.clearCookie).not.toHaveBeenCalled();
  });

  it('sid phải là chuỗi, không rỗng, tối đa 50 ký tự', () => {
    const errorsOf = (sid: unknown) => validateSync(plainToInstance(SessionSidParams, { sid })).length;
    expect(errorsOf('0b8f5c1e-6d0a-4f7e-9a51-3c2d1e0f9a77')).toBe(0);
    expect(errorsOf('')).toBeGreaterThan(0);
    expect(errorsOf('x'.repeat(51))).toBeGreaterThan(0);
  });

  it('đăng nhập chuyển RT cũ trong cookie xuống service (để thu hồi RELOGIN)', async () => {
    const { controller, auth, reply } = make();
    await controller.login({ username: 'nv', password: 'p' }, req({ refreshToken: 'rt-cu' }), reply as never);
    expect(auth.login).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'rt-cu');
  });

  it('RT trong body chỉ được dùng khi AUTH_REFRESH_IN_BODY=true', async () => {
    const off = make(false);
    await off.controller.login({ username: 'nv', password: 'p', refreshToken: 'rt-body' }, req(), off.reply as never);
    expect(off.auth.login).toHaveBeenCalledWith(expect.anything(), expect.anything(), undefined);
    const on = make(true);
    await on.controller.login({ username: 'nv', password: 'p', refreshToken: 'rt-body' }, req(), on.reply as never);
    expect(on.auth.login).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'rt-body');
  });
});
