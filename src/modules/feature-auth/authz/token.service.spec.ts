import { createHash } from 'crypto';
import { ErrorCode } from 'src/common/types/error-code';
import { TokenService } from './token.service';

const AUTH = { id: 'auth-1', userId: 'u1', password: 'hash' };
const USER = { id: 'u1', status: 'ACTIVE', isDeleted: false, role: { code: 'SALES_STAFF' } };
const CTX = { ip: '1.1.1.1', userAgent: 'UA', requestId: null };

function makeService(overrides: { prisma?: Record<string, unknown>; tx?: Record<string, unknown> } = {}) {
  const tx = {
    auth: { findFirst: jest.fn().mockResolvedValue(AUTH) },
    user: { findFirst: jest.fn().mockResolvedValue(USER) },
    refreshToken: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    ...overrides.tx,
  };
  const transactions = { forUser: jest.fn((_userId: string, work: (client: unknown) => unknown) => work(tx)) };
  const sessions = { activate: jest.fn(), revoke: jest.fn() };
  const prisma = {
    refreshToken: { findFirst: jest.fn(), updateMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    user: { findFirst: jest.fn().mockResolvedValue(USER) },
    ...overrides.prisma,
  };
  const security = { record: jest.fn().mockResolvedValue(undefined) };
  const jwt = { signAsync: jest.fn().mockResolvedValue('access-token') };
  const service = new TokenService(
    prisma as never,
    transactions as never,
    sessions as never,
    jwt as never,
    { refreshTtl: 3600 } as never,
    security as never,
  );
  return { service, tx, transactions, sessions, prisma, security };
}

const errorCodeOf = async (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: { getResponse?: () => { code?: number } }) => error.getResponse?.().code,
  );

const errorBodyOf = async (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: { getStatus?: () => number; getResponse?: () => Record<string, unknown> }) => ({
      status: error.getStatus?.(),
      ...error.getResponse?.(),
    }),
  );

const sha256 = (raw: string) => createHash('sha256').update(raw).digest('hex');
const LIVE = { userId: 'u1', revokedAt: null, expiresAt: { gt: expect.any(Date) as Date } };

describe('TokenService.login — đa phiên, tối đa 5', () => {
  it('dưới 5 phiên sống: khoá theo người dùng, đếm trong tx, GIỮ NGUYÊN phiên cũ rồi cấp phiên mới', async () => {
    const { service, tx, transactions } = makeService();
    tx.refreshToken.count.mockResolvedValue(4);

    const pair = await service.login(AUTH as never, CTX);

    expect(transactions.forUser).toHaveBeenCalledWith('u1', expect.any(Function));
    expect(tx.refreshToken.count).toHaveBeenCalledWith({ where: LIVE });
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(tx.refreshToken.create).toHaveBeenCalledTimes(1);
    expect(pair.accessToken).toBe('access-token');
  });

  it('đã đủ 5 phiên sống: đăng nhập thứ 6 thu hồi CẢ 5 với lý do SESSION_LIMIT trước khi cấp phiên mới', async () => {
    const { service, tx } = makeService();
    tx.refreshToken.count.mockResolvedValue(5);
    tx.refreshToken.updateMany.mockResolvedValue({ count: 5 });

    await service.login(AUTH as never, CTX);

    expect(tx.refreshToken.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
      where: LIVE,
      data: { revokedAt: expect.any(Date) as Date, revokeReason: 'SESSION_LIMIT' },
    });
    expect(tx.refreshToken.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.refreshToken.create.mock.invocationCallOrder[0],
    );
  });

  it('vượt giới hạn: nhân viên ghi SESSION_LIMIT_EXCEEDED cùng tx, trước LOGIN_OK', async () => {
    const { service, tx, security } = makeService();
    tx.refreshToken.count.mockResolvedValue(5);
    tx.refreshToken.updateMany.mockResolvedValue({ count: 5 });

    await service.login(AUTH as never, CTX);

    const [events, client] = security.record.mock.calls[0] as [Record<string, unknown>[], unknown];
    expect(client).toBe(tx);
    expect(events.map((e) => e.type)).toEqual(['AUTH.SESSION_LIMIT_EXCEEDED', 'AUTH.LOGIN_OK']);
    expect(events[0]).toMatchObject({ actorId: 'u1', metadata: { limit: 5, revokedCount: 5 } });
  });

  it('đăng nhập lại cùng trình duyệt: thu hồi phiên của RT cũ (RELOGIN, lọc theo userId) TRƯỚC khi đếm', async () => {
    const { service, tx } = makeService();
    tx.refreshToken.count.mockResolvedValue(4);

    await service.login(AUTH as never, CTX, 'rt-cu');

    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { tokenHash: sha256('rt-cu'), userId: 'u1', revokedAt: null },
      data: { revokedAt: expect.any(Date) as Date, revokeReason: 'RELOGIN' },
    });
    expect(tx.refreshToken.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.refreshToken.count.mock.invocationCallOrder[0],
    );
  });

  it('RT cũ của người khác: câu thu hồi chỉ khớp phiên của chính người đăng nhập — không đụng phiên người khác', async () => {
    const { service, tx } = makeService();
    // Mô phỏng DB: dòng của RT này thuộc u2 nên điều kiện `userId: 'u1'` không khớp dòng nào.
    const rows = [{ tokenHash: sha256('rt-cua-u2'), userId: 'u2', revokedAt: null as Date | null }];
    tx.refreshToken.updateMany.mockImplementation(
      ({ where, data }: { where: { tokenHash?: string; userId: string }; data: { revokedAt: Date } }) => {
        const hit = rows.filter(
          (r) => r.userId === where.userId && (!where.tokenHash || r.tokenHash === where.tokenHash),
        );
        hit.forEach((r) => (r.revokedAt = data.revokedAt));
        return Promise.resolve({ count: hit.length });
      },
    );

    await service.login(AUTH as never, CTX, 'rt-cua-u2');

    expect(rows[0].revokedAt).toBeNull();
    expect(tx.refreshToken.create).toHaveBeenCalledTimes(1);
  });

  it('nhân viên login đúng ghi LOGIN_OK trong tx forUser, kèm sid', async () => {
    const { service, tx, security } = makeService();
    await service.login(AUTH as never, CTX);
    expect(security.record).toHaveBeenCalledTimes(1);
    const [events, client] = security.record.mock.calls[0] as [Record<string, unknown>[], unknown];
    expect(client).toBe(tx);
    expect(events[0]).toMatchObject({
      type: 'AUTH.LOGIN_OK',
      actorId: 'u1',
      actorRoleCode: 'SALES_STAFF',
      context: CTX,
      sessionId: expect.any(String) as string,
    });
    expect(JSON.stringify(events)).not.toMatch(/password|username/i);
  });

  it('khách hàng login đúng KHÔNG ghi gì', async () => {
    const { service, security } = makeService({
      tx: { user: { findFirst: jest.fn().mockResolvedValue({ ...USER, role: { code: 'CUSTOMER' } }) } },
    });
    await service.login(AUTH as never, CTX);
    expect(security.record).not.toHaveBeenCalled();
  });

  it('mật khẩu vừa bị đổi trong lúc so bcrypt → LOGIN_INVALID, không cấp phiên', async () => {
    const { service, tx } = makeService({
      tx: { auth: { findFirst: jest.fn().mockResolvedValue({ ...AUTH, password: 'hash-moi' }) } },
    });
    expect(await errorCodeOf(service.login(AUTH as never, CTX))).toBe(ErrorCode.LOGIN_INVALID);
    expect(tx.refreshToken.create).not.toHaveBeenCalled();
  });
});

describe('TokenService.refresh', () => {
  const live = { id: 'rt1', sid: 's1', userId: 'u1', revokedAt: null, expiresAt: new Date(Date.now() + 60_000) };

  it('không mở transaction phiên (không khoá) — chỉ đọc phiên và ghi lần sử dụng', async () => {
    const { service, transactions, prisma } = makeService({
      prisma: { refreshToken: { findFirst: jest.fn().mockResolvedValue(live), updateMany: jest.fn() } },
    });
    await expect(service.refresh('raw', CTX)).resolves.toEqual({ accessToken: 'access-token' });
    expect(transactions.forUser).not.toHaveBeenCalled();
    expect((prisma.refreshToken as { updateMany: jest.Mock }).updateMany).toHaveBeenCalled();
  });

  it('người dùng không còn hoạt động → thu hồi phiên rồi báo SESSION_REVOKED', async () => {
    const { service, sessions } = makeService({
      prisma: {
        refreshToken: { findFirst: jest.fn().mockResolvedValue(live), updateMany: jest.fn() },
        user: { findFirst: jest.fn().mockResolvedValue({ ...USER, status: 'LOCKED' }) },
      },
    });
    expect(await errorCodeOf(service.refresh('raw', CTX))).toBe(ErrorCode.SESSION_REVOKED);
    expect(sessions.revoke).toHaveBeenCalledWith('s1', 'USER_INACTIVE');
  });

  it('người dùng không còn hoạt động: body lỗi kèm details.reason USER_INACTIVE', async () => {
    const { service } = makeService({
      prisma: {
        refreshToken: { findFirst: jest.fn().mockResolvedValue(live), updateMany: jest.fn() },
        user: { findFirst: jest.fn().mockResolvedValue({ ...USER, status: 'LOCKED' }) },
      },
    });
    expect(await errorBodyOf(service.refresh('raw', CTX))).toEqual({
      status: 401,
      code: ErrorCode.SESSION_REVOKED,
      message: 'Tài khoản đã bị khoá hoặc ngừng hoạt động',
      details: { reason: 'USER_INACTIVE' },
    });
  });

  it('refresh bị từ chối vì user LOCKED ghi REFRESH_DENIED_INACTIVE; refresh thành công KHÔNG ghi', async () => {
    const denied = makeService({
      prisma: {
        refreshToken: { findFirst: jest.fn().mockResolvedValue(live), updateMany: jest.fn() },
        user: { findFirst: jest.fn().mockResolvedValue({ ...USER, status: 'LOCKED' }) },
      },
    });
    await errorCodeOf(denied.service.refresh('raw', CTX));
    expect(denied.security.record).toHaveBeenCalledWith([
      {
        type: 'AUTH.REFRESH_DENIED_INACTIVE',
        actorId: 'u1',
        actorRoleCode: 'SALES_STAFF',
        sessionId: 's1',
        context: CTX,
      },
    ]);

    const ok = makeService({
      prisma: { refreshToken: { findFirst: jest.fn().mockResolvedValue(live), updateMany: jest.fn() } },
    });
    await ok.service.refresh('raw', CTX);
    expect(ok.security.record).not.toHaveBeenCalled();
  });

  it('ghi REFRESH_DENIED_INACTIVE hỏng không đổi lỗi trả về (vẫn SESSION_REVOKED)', async () => {
    const { service, security } = makeService({
      prisma: {
        refreshToken: { findFirst: jest.fn().mockResolvedValue(live), updateMany: jest.fn() },
        user: { findFirst: jest.fn().mockResolvedValue({ ...USER, status: 'LOCKED' }) },
      },
    });
    security.record.mockRejectedValue(new Error('db down'));
    const logSpy = jest.spyOn(service['logger'], 'error').mockImplementation();
    expect(await errorCodeOf(service.refresh('raw', CTX))).toBe(ErrorCode.SESSION_REVOKED);
    expect(logSpy).toHaveBeenCalledTimes(1);
  });

  it('khách hàng bị từ chối refresh: KHÔNG ghi', async () => {
    const { service, security } = makeService({
      prisma: {
        refreshToken: { findFirst: jest.fn().mockResolvedValue(live), updateMany: jest.fn() },
        user: { findFirst: jest.fn().mockResolvedValue({ ...USER, isDeleted: true, role: { code: 'CUSTOMER' } }) },
      },
    });
    await errorCodeOf(service.refresh('raw', CTX));
    expect(security.record).not.toHaveBeenCalled();
  });

  it('phiên đã thu hồi → SESSION_REVOKED, không cấp AT', async () => {
    const { service } = makeService({
      prisma: { refreshToken: { findFirst: jest.fn().mockResolvedValue({ ...live, revokedAt: new Date() }) } },
    });
    expect(await errorCodeOf(service.refresh('raw', CTX))).toBe(ErrorCode.SESSION_REVOKED);
  });

  it('phiên bị thu hồi vì quá 5 thiết bị → SESSION_REVOKED kèm lý do SESSION_LIMIT và câu tiếng Việt', async () => {
    const { service } = makeService({
      prisma: {
        refreshToken: {
          findFirst: jest.fn().mockResolvedValue({ ...live, revokedAt: new Date(), revokeReason: 'SESSION_LIMIT' }),
        },
      },
    });
    expect(await errorBodyOf(service.refresh('raw', CTX))).toEqual({
      status: 401,
      code: ErrorCode.SESSION_REVOKED,
      message: 'Bạn đã bị đăng xuất vì tài khoản đăng nhập quá 5 thiết bị',
      details: { reason: 'SESSION_LIMIT' },
    });
  });

  it('phiên thu hồi từ trước khi có cột lý do (null) → body cũ, không có details', async () => {
    const { service } = makeService({
      prisma: {
        refreshToken: {
          findFirst: jest.fn().mockResolvedValue({ ...live, revokedAt: new Date(), revokeReason: null }),
        },
      },
    });
    expect(await errorBodyOf(service.refresh('raw', CTX))).toEqual({
      status: 401,
      code: ErrorCode.SESSION_REVOKED,
      message: 'Phiên đăng nhập đã bị thu hồi',
    });
  });
});

describe('TokenService.logout', () => {
  it('thu hồi phiên hiện tại với lý do LOGOUT', async () => {
    const { service, sessions } = makeService();
    await service.logout('s1', undefined);
    expect(sessions.revoke).toHaveBeenCalledWith('s1', 'LOGOUT');
  });
});

describe('TokenService.listSessions', () => {
  const ME = { userId: 'u1', sid: 's-hien-tai', role: 'SALES_STAFF' };
  const at = (iso: string) => new Date(iso);
  const rows = [
    {
      sid: 's-cu',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/120.0',
      ip: '1.1.1.1',
      createdAt: at('2026-12-01T00:00:00Z'),
      lastUsedAt: null,
      expiresAt: at('2026-12-08T00:00:00Z'),
    },
    {
      sid: 's-hien-tai',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
      ip: '2.2.2.2',
      createdAt: at('2026-11-30T00:00:00Z'),
      lastUsedAt: null,
      expiresAt: at('2026-12-07T00:00:00Z'),
    },
    {
      sid: 's-moi-dung',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Version/17.0 Mobile/15E148 Safari/604.1',
      ip: null,
      createdAt: at('2026-11-29T00:00:00Z'),
      lastUsedAt: at('2026-12-02T00:00:00Z'),
      expiresAt: at('2026-12-06T00:00:00Z'),
    },
  ];

  it('chỉ đọc phiên còn sống của chính mình, chọn cột tường minh (không tokenHash/id)', async () => {
    const { service, prisma } = makeService();
    const findMany = (prisma.refreshToken as { findMany: jest.Mock }).findMany;
    findMany.mockResolvedValue(rows);

    const list = await service.listSessions(ME as never);

    expect(findMany).toHaveBeenCalledWith({
      where: LIVE,
      select: { sid: true, userAgent: true, ip: true, createdAt: true, lastUsedAt: true, expiresAt: true },
    });
    for (const item of list) {
      expect(Object.keys(item).sort()).toEqual(
        ['createdAt', 'current', 'device', 'expiresAt', 'ip', 'lastUsedAt', 'sid', 'userAgent'].sort(),
      );
    }
    expect(JSON.stringify(list)).not.toMatch(/tokenHash/);
  });

  it('phiên hiện tại đứng đầu, đánh dấu current; còn lại theo lastUsedAt/createdAt giảm dần; có tên thiết bị', async () => {
    const { service, prisma } = makeService();
    (prisma.refreshToken as { findMany: jest.Mock }).findMany.mockResolvedValue(rows);

    const list = await service.listSessions(ME as never);

    expect(list.map((s) => [s.sid, s.current, s.device])).toEqual([
      ['s-hien-tai', true, 'Chrome · Windows'],
      ['s-moi-dung', false, 'Safari · iOS'],
      ['s-cu', false, 'Firefox · Linux'],
    ]);
  });
});

describe('TokenService.revokeSession', () => {
  const ME = { userId: 'u1', sid: 's-hien-tai', role: 'SALES_STAFF' };

  it('thu hồi phiên khác của chính mình: REVOKED_BY_USER, khoá theo người dùng, ghi SESSION_REVOKED_BY_USER cùng tx', async () => {
    const { service, tx, transactions, security } = makeService();
    tx.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    tx.refreshToken.findFirst.mockResolvedValue({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      ip: '203.0.113.7',
    });

    await expect(service.revokeSession(ME as never, 's-khac', CTX)).resolves.toBe(false);

    expect(transactions.forUser).toHaveBeenCalledWith('u1', expect.any(Function));
    // Đọc thiết bị/IP của đúng phiên sắp thu hồi (cùng điều kiện, trong tx), không đọc tokenHash.
    expect(tx.refreshToken.findFirst).toHaveBeenCalledWith({
      where: { sid: 's-khac', ...LIVE },
      select: { userAgent: true, ip: true },
    });
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { sid: 's-khac', ...LIVE },
      data: { revokedAt: expect.any(Date) as Date, revokeReason: 'REVOKED_BY_USER' },
    });
    expect(security.record).toHaveBeenCalledWith(
      [
        {
          type: 'AUTH.SESSION_REVOKED_BY_USER',
          actorId: 'u1',
          actorRoleCode: 'SALES_STAFF',
          sessionId: 's-hien-tai',
          context: CTX,
          metadata: { revokedSessionId: 's-khac', device: 'Chrome · Windows', ip: '203.0.113.7' },
        },
      ],
      tx,
    );
  });

  it('phiên bị thu hồi không có userAgent/ip: device "Thiết bị không xác định", ip null', async () => {
    const { service, tx, security } = makeService();
    tx.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    tx.refreshToken.findFirst.mockResolvedValue({ userAgent: null, ip: null });

    await service.revokeSession(ME as never, 's-khac', CTX);

    expect(security.record).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          metadata: { revokedSessionId: 's-khac', device: 'Thiết bị không xác định', ip: null },
        }),
      ],
      tx,
    );
  });

  it('sid của người khác / đã thu hồi / hết hạn (không khớp dòng nào) → 404 SESSION_NOT_FOUND, không ghi sự kiện', async () => {
    const { service, tx, security } = makeService();
    tx.refreshToken.updateMany.mockResolvedValue({ count: 0 });

    expect(await errorBodyOf(service.revokeSession(ME as never, 's-cua-nguoi-khac', CTX))).toEqual({
      status: 404,
      code: ErrorCode.SESSION_NOT_FOUND,
      message: 'Không tìm thấy phiên đăng nhập',
    });
    expect(security.record).not.toHaveBeenCalled();
  });

  it('sid là phiên hiện tại: như đăng xuất (LOGOUT), trả true để xoá cookie, không ghi sự kiện', async () => {
    const { service, tx, security } = makeService();
    tx.refreshToken.updateMany.mockResolvedValue({ count: 1 });

    await expect(service.revokeSession(ME as never, 's-hien-tai', CTX)).resolves.toBe(true);
    expect(tx.refreshToken.findFirst).not.toHaveBeenCalled();
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { revokedAt: expect.any(Date) as Date, revokeReason: 'LOGOUT' } }),
    );
    expect(security.record).not.toHaveBeenCalled();
  });

  it('khách hàng thu hồi phiên khác: không ghi sự kiện', async () => {
    const { service, tx, security } = makeService();
    tx.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    await service.revokeSession({ ...ME, role: 'CUSTOMER' } as never, 's-khac', CTX);
    expect(security.record).not.toHaveBeenCalled();
    expect(tx.refreshToken.findFirst).not.toHaveBeenCalled();
  });
});
