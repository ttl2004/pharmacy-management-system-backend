import { PrismaClient } from '@prisma/client';
import { createTestPrisma, resetSchema } from 'src/test-support/db-test';
import { SecurityEventService } from 'src/providers/security-event/security-event.service';
import { MAX_SESSIONS_PER_USER } from './auth.config';
import { SessionTransactions } from './session.store';
import { TokenService } from './token.service';

/** Đa phiên đăng nhập trên Postgres thật: giới hạn 5 phiên, đăng nhập lại, và khoá advisory khi đăng nhập song song. */
describe('giới hạn phiên đăng nhập (db)', () => {
  let prisma: PrismaClient;
  let tokens: TokenService;
  const ctx = { ip: '1.1.1.1', userAgent: 'UA', requestId: null };

  beforeAll(async () => {
    prisma = await createTestPrisma();
    const jwt = { signAsync: () => Promise.resolve('access-token') };
    const sessions = { activate: () => Promise.resolve() };
    tokens = new TokenService(
      prisma as never,
      new SessionTransactions(prisma as never),
      sessions as never,
      jwt as never,
      { refreshTtl: 3600 } as never,
      new SecurityEventService(prisma as never),
    );
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  let auth: { id: string; userId: string; password: string };
  beforeEach(async () => {
    await resetSchema(prisma);
    const role = await prisma.role.create({ data: { code: 'SALES_STAFF', name: 'Bán hàng', level: 40 } });
    const user = await prisma.user.create({ data: { fullName: 'NV', roleId: role.id } });
    auth = await prisma.auth.create({ data: { username: 'nv01', password: 'hash', userId: user.id } });
  });

  const live = () =>
    prisma.refreshToken.count({ where: { userId: auth.userId, revokedAt: null, expiresAt: { gt: new Date() } } });

  it('5 lần đăng nhập giữ cả 5 phiên; lần thứ 6 thu hồi cả 5 (SESSION_LIMIT) và ghi SESSION_LIMIT_EXCEEDED', async () => {
    for (let i = 0; i < MAX_SESSIONS_PER_USER; i++) await tokens.login(auth as never, ctx);
    expect(await live()).toBe(5);

    await tokens.login(auth as never, ctx);

    expect(await live()).toBe(1);
    expect(await prisma.refreshToken.count({ where: { userId: auth.userId, revokeReason: 'SESSION_LIMIT' } })).toBe(5);
    const event = await prisma.securityEvent.findFirstOrThrow({ where: { type: 'AUTH.SESSION_LIMIT_EXCEEDED' } });
    expect(event.metadata).toEqual({ limit: 5, revokedCount: 5 });
  });

  it('đăng nhập lại bằng RT cũ của cùng trình duyệt: thu hồi phiên đó (RELOGIN), không chiếm thêm chỗ', async () => {
    const first = await tokens.login(auth as never, ctx);
    await tokens.login(auth as never, ctx, first.refreshToken);
    expect(await live()).toBe(1);
    expect(await prisma.refreshToken.count({ where: { revokeReason: 'RELOGIN' } })).toBe(1);
  });

  it('10 lần đăng nhập song song: khoá advisory theo người dùng → không lúc nào vượt 5 phiên sống', async () => {
    await Promise.all(Array.from({ length: 10 }, () => tokens.login(auth as never, ctx)));
    // Nối tiếp: lần 1–5 cộng dồn, lần 6 thu hồi cả 5, lần 7–10 cộng dồn → còn đúng 5. Không khoá thì sẽ > 5.
    expect(await live()).toBe(5);
    expect(await prisma.refreshToken.count({ where: { revokeReason: 'SESSION_LIMIT' } })).toBe(5);
  });
});
