import 'reflect-metadata';
import cookie from '@fastify/cookie';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ThrottlerGuard } from '@nestjs/throttler';
import { SessionRevokeReason } from '@prisma/client';
import { createFastifyAdapter } from 'src/common/configs/fastify-adapter';
import { ResolveExceptionFilter } from 'src/common/exceptions/resolve.exception';
import { UserThrottlerGuard } from 'src/common/guards/user-throttler.guard';
import { ErrorCode } from 'src/common/types/error-code';
import { AuthConfig } from './auth.config';
import { authError, sessionRevokedError } from './auth.error';
import { AuthzController } from './authz.controller';
import { AuthzService } from './authz.service';
import { AuthzGuard } from './guards/auth.guard';
import { PasswordService } from './password.service';

const CONFIG = {
  cookieName: 'refreshToken',
  cookieOptions: { httpOnly: true, secure: false, sameSite: 'strict', path: '/api/auth' },
  refreshTtl: 3600,
  refreshInBody: false,
};
const req = (cookies: Record<string, string> = {}) => ({ cookies, headers: {}, ip: '1.1.1.1', id: 'r1' }) as never;

describe('POST /auth/refresh — xoá cookie khi RT bị từ chối', () => {
  function make(error: unknown) {
    const auth = { refreshToken: jest.fn().mockRejectedValue(error) };
    const controller = new AuthzController(auth as never, CONFIG as never, {} as never);
    const reply = { clearCookie: jest.fn(), setCookie: jest.fn(), header: jest.fn() };
    return { controller, reply };
  }

  it.each([
    ['SESSION_REVOKED kèm lý do', sessionRevokedError(SessionRevokeReason.SESSION_LIMIT)],
    ['SESSION_REVOKED không lý do', sessionRevokedError(null)],
    ['INVALID_TOKEN', authError(ErrorCode.INVALID_TOKEN)],
    ['TOKEN_EXPIRED', authError(ErrorCode.TOKEN_EXPIRED)],
  ])('%s → xoá cookie (cùng options như logout) và ném lại nguyên lỗi', async (_name, error) => {
    const { controller, reply } = make(error);
    await expect(controller.refresh({}, req({ refreshToken: 'rt' }), reply as never)).rejects.toBe(error);
    expect(reply.clearCookie).toHaveBeenCalledWith('refreshToken', CONFIG.cookieOptions);
  });

  it('lỗi khác (DB, 500) → giữ cookie để thử lại', async () => {
    const error = new Error('db down');
    const { controller, reply } = make(error);
    await expect(controller.refresh({}, req({ refreshToken: 'rt' }), reply as never)).rejects.toBe(error);
    expect(reply.clearCookie).not.toHaveBeenCalled();
  });
});

describe('POST /auth/refresh qua Fastify + ResolveExceptionFilter — Set-Cookie đi kèm phản hồi lỗi', () => {
  let app: NestFastifyApplication;
  const refreshToken = jest.fn();
  const allow = { canActivate: () => true };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthzController],
      providers: [
        { provide: AuthzService, useValue: { refreshToken } },
        { provide: AuthConfig, useValue: CONFIG },
        { provide: PasswordService, useValue: {} },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue(allow)
      .overrideGuard(UserThrottlerGuard)
      .useValue(allow)
      .overrideGuard(AuthzGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(createFastifyAdapter({ TRUST_PROXY: 0 }));
    await app.register(cookie);
    app.useGlobalFilters(new ResolveExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });
  afterAll(() => app.close());

  const post = () => app.inject({ method: 'POST', url: '/auth/refresh', cookies: { refreshToken: 'rt' }, payload: {} });
  const setCookieOf = (header: string | string[] | number | undefined) =>
    ([] as string[]).concat((header as string | string[] | undefined) ?? []);

  it('SESSION_REVOKED: body giữ details.reason và có Set-Cookie xoá refreshToken', async () => {
    refreshToken.mockRejectedValueOnce(sessionRevokedError(SessionRevokeReason.REVOKED_BY_USER));
    const res = await post();
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({
      code: ErrorCode.SESSION_REVOKED,
      details: { reason: 'REVOKED_BY_USER' },
    });
    const cleared = setCookieOf(res.headers['set-cookie']).find((c) => c.startsWith('refreshToken='));
    expect(cleared).toBeDefined();
    expect(cleared).toMatch(/^refreshToken=;/);
    expect(cleared).toMatch(/Path=\/api\/auth/);
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it('lỗi 500 → không có Set-Cookie refreshToken', async () => {
    refreshToken.mockRejectedValueOnce(new Error('db down'));
    // Filter ghi log mọi lỗi 5xx — ở đây là lỗi cố ý, không in ra cho đỡ rác.
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const res = await post();
    logged.mockRestore();
    expect(res.statusCode).toBe(500);
    expect(setCookieOf(res.headers['set-cookie']).some((c) => c.startsWith('refreshToken='))).toBe(false);
  });
});
