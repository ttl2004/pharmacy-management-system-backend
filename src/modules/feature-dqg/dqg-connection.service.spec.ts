import { AuthRole } from 'src/common/types/common.enum';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { CsdlDuocLoginError } from 'src/providers/csdl-duoc/csdl-duoc-http.client';
import { DqgAccountService } from 'src/providers/csdl-duoc/dqg-account.service';
import { DqgConnectionService } from './dqg-connection.service';

jest.mock('src/common/databases/advisory-lock', () => ({ lockAdvisoryKeys: jest.fn().mockResolvedValue(undefined) }));

const BRANCH = '11111111-1111-4111-8111-111111111111';

const actorOf = (role: AuthRole) =>
  ({ user: { userId: 'u1', role, branchId: role === AuthRole.SUPER_ADMIN ? null : BRANCH } }) as never;

const chainView = {
  id: 'acc-1',
  kind: 'CHAIN',
  username: '0865701903',
  usernameMasked: '08******03',
  status: 'ACTIVE',
  lastLoginError: null,
  createdAt: new Date('2026-12-01T00:00:00Z'),
};

function build(opts: { chain?: typeof chainView | null } = {}) {
  const chain = opts.chain === undefined ? chainView : opts.chain;
  const tx = {
    branchDqgConnection: { findUnique: jest.fn(), upsert: jest.fn() },
    dqgSubmission: { findFirst: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => Promise.resolve(cb(tx))),
    branch: {
      findFirst: jest.fn().mockResolvedValue({ id: BRANCH, code: 'CN1', name: 'Chi nhánh 1' }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    branchDqgConnection: {
      count: jest.fn().mockResolvedValue(2),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    dqgSubmission: { count: jest.fn().mockResolvedValue(0), groupBy: jest.fn(), findMany: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([{ count: 0 }]),
  };
  const accounts = {
    getChainAccount: jest.fn().mockResolvedValue(chain),
    getChainUsername: jest.fn().mockResolvedValue(chain?.username ?? null),
    upsert: jest.fn().mockResolvedValue({ account: chainView, created: true }),
    // getChainAccount dùng cho audit của test đăng nhập

    changePassword: jest.fn().mockResolvedValue(chainView),
    changeChainUsername: jest.fn().mockResolvedValue(chainView),
    verifyLogin: jest.fn().mockResolvedValue(undefined),
    getById: jest.fn(),
  };
  const builder = { countOpeningLines: jest.fn().mockResolvedValue(new Map()) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new DqgConnectionService(
    prisma as never,
    accounts as never,
    builder as never,
    { rewindCursor: jest.fn() } as never,
    audit as never,
  );
  return { service, prisma, accounts, audit };
}

/** Entry đầu tiên của lần ghi nhật ký đầu tiên. */
const firstEntry = (record: jest.Mock): { event: string; after?: unknown } =>
  (record.mock.calls as [unknown, unknown, { event: string; after?: unknown }[]][])[0][2][0];

const connectDto = { connectionType: 'chain', practiceLicenseCode: 'GCN-1', pushOpeningBalance: false } as never;

describe('DqgConnectionService: chỉ SUPER_ADMIN được ghi kết nối', () => {
  it.each([
    [
      'PUT chain-account',
      (s: DqgConnectionService) =>
        s.updateChainAccount({ username: 'a', password: 'b', mode: 'password' }, actorOf(AuthRole.ADMIN)),
    ],
    [
      'POST chain-account/test',
      (s: DqgConnectionService) => s.testChainAccount({ username: 'a', password: 'b' }, actorOf(AuthRole.ADMIN)),
    ],
    ['POST connections/:branchId', (s: DqgConnectionService) => s.connect(BRANCH, connectDto, actorOf(AuthRole.ADMIN))],
    ['DELETE connections/:branchId', (s: DqgConnectionService) => s.disconnect(BRANCH, actorOf(AuthRole.ADMIN))],
    ['DELETE connections/chain-account', (s: DqgConnectionService) => s.deleteChainAccount(actorOf(AuthRole.ADMIN))],
  ])('ADMIN gọi %s → PERMISSION_DENIED', async (_name, call) => {
    const { service, accounts } = build();
    await expect(call(service)).rejects.toMatchObject({ response: { code: ErrorCode.PERMISSION_DENIED } });
    expect(accounts.upsert).not.toHaveBeenCalled();
    expect(accounts.verifyLogin).not.toHaveBeenCalled();
  });
});

describe('DqgConnectionService.updateChainAccount()', () => {
  it('chưa có tài khoản chuỗi → tạo mới (upsert CHAIN) và ghi nhật ký', async () => {
    const { service, accounts, audit } = build({ chain: null });
    const result = await service.updateChainAccount(
      { username: '0865701903', password: 'pw', mode: 'password' },
      actorOf(AuthRole.SUPER_ADMIN),
    );
    expect(accounts.upsert).toHaveBeenCalledWith('CHAIN', '0865701903', 'pw', 'u1');
    expect(audit.record).toHaveBeenCalled();
    expect(result).toMatchObject({ usernameMasked: '08******03', branchCount: 2 });
    expect(result).not.toHaveProperty('password');
  });

  it('đã có, cùng username → chỉ đổi mật khẩu', async () => {
    const { service, accounts } = build();
    await service.updateChainAccount(
      { username: '0865701903', password: 'pw2', mode: 'password' },
      actorOf(AuthRole.SUPER_ADMIN),
    );
    expect(accounts.changePassword).toHaveBeenCalledWith('acc-1', 'pw2', 'u1');
    expect(accounts.upsert).not.toHaveBeenCalled();
  });

  it('đã có, khác username → đổi tài khoản', async () => {
    const { service, accounts } = build();
    await service.updateChainAccount(
      { username: '0999999999', password: 'pw', mode: 'switch' },
      actorOf(AuthRole.SUPER_ADMIN),
    );
    expect(accounts.changeChainUsername).toHaveBeenCalledWith('acc-1', '0999999999', 'pw', 'u1');
  });
});

describe('DqgConnectionService.updateChainAccount() mode / username đầy đủ / P2002', () => {
  const sa = actorOf(AuthRole.SUPER_ADMIN);

  it('mode password + khác tên → 1629, không đăng nhập thử, không ghi', async () => {
    const { service, accounts, audit } = build();
    await expect(
      service.updateChainAccount({ username: '0999999999', password: 'pw', mode: 'password' }, sa),
    ).rejects.toMatchObject({ errorCode: ErrorCode.DQG_CHAIN_USERNAME_MISMATCH });
    expect(accounts.changePassword).not.toHaveBeenCalled();
    expect(accounts.changeChainUsername).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('mode switch + trùng tên → coi như đổi mật khẩu', async () => {
    const { service, accounts } = build();
    await service.updateChainAccount({ username: '0865701903', password: 'pw2', mode: 'switch' }, sa);
    expect(accounts.changePassword).toHaveBeenCalledWith('acc-1', 'pw2', 'u1');
    expect(accounts.changeChainUsername).not.toHaveBeenCalled();
  });

  it('response PUT có username đầy đủ; audit chỉ ghi usernameMasked', async () => {
    const { service, audit } = build();
    const result = await service.updateChainAccount({ username: '0865701903', password: 'pw', mode: 'password' }, sa);
    expect(result).toMatchObject({ username: '0865701903', usernameMasked: '08******03' });
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('0865701903');
  });

  it('request đồng thời cùng tên (upsert thấy đã có) → ghi PASSWORD_CHANGED, không CREATED lần hai', async () => {
    const { service, accounts, audit } = build({ chain: null });
    accounts.upsert.mockResolvedValue({ account: chainView, created: false });
    await service.updateChainAccount({ username: '0865701903', password: 'pw', mode: 'password' }, sa);
    expect(firstEntry(audit.record).event).toBe('DQG_ACCOUNT.PASSWORD_CHANGED');
  });

  it('tạo mới → ghi CREATED', async () => {
    const { service, audit } = build({ chain: null });
    await service.updateChainAccount({ username: '0865701903', password: 'pw', mode: 'password' }, sa);
    expect(firstEntry(audit.record).event).toBe('DQG_ACCOUNT.CREATED');
  });
});

describe('DqgConnectionService.testChainAccount()', () => {
  it('đăng nhập đúng → { ok: true }', async () => {
    const { service, accounts } = build();
    await expect(
      service.testChainAccount({ username: 'a', password: 'b' }, actorOf(AuthRole.SUPER_ADMIN)),
    ).resolves.toEqual({ ok: true });
    expect(accounts.verifyLogin).toHaveBeenCalledWith('a', 'b');
  });

  it('sai thông tin → DQG_LOGIN_FAILED (qua DqgAccountService thật), không lưu gì', async () => {
    const http = { testLogin: jest.fn().mockRejectedValue(new CsdlDuocLoginError('sai')), invalidateToken: jest.fn() };
    const prisma = {
      dqgAccount: { create: jest.fn(), update: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
    };
    const real = new DqgAccountService(prisma as never, http as never, {} as never);
    const { service } = build();
    (service as unknown as { accounts: unknown }).accounts = real;
    await expect(
      service.testChainAccount({ username: 'a', password: 'b' }, actorOf(AuthRole.SUPER_ADMIN)),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.DQG_LOGIN_FAILED,
    });
    expect(prisma.dqgAccount.create).not.toHaveBeenCalled();
    expect(http.invalidateToken).not.toHaveBeenCalled();
  });
});

describe('DqgConnectionService.testChainAccount() audit', () => {
  it('thành công và thất bại đều ghi LOGIN_TESTED chỉ với usernameMasked', async () => {
    const ok = build();
    await ok.service.testChainAccount({ username: '0865701903', password: 'secret' }, actorOf(AuthRole.SUPER_ADMIN));
    const entry = firstEntry(ok.audit.record);
    expect(entry).toMatchObject({
      event: 'DQG_ACCOUNT.LOGIN_TESTED',
      after: { usernameMasked: '08******03', result: 'ok' },
    });
    expect(JSON.stringify(ok.audit.record.mock.calls)).not.toContain('secret');
    expect(JSON.stringify(ok.audit.record.mock.calls)).not.toContain('0865701903');

    const bad = build();
    bad.accounts.verifyLogin.mockRejectedValue(new Error('x'));
    await expect(
      bad.service.testChainAccount({ username: '0865701903', password: 'secret' }, actorOf(AuthRole.SUPER_ADMIN)),
    ).rejects.toThrow('x');
    expect(firstEntry(bad.audit.record).after).toMatchObject({ result: 'error' });
  });

  it('result: sai thông tin → fail; lỗi kết nối → error; không ghi tên đầy đủ', async () => {
    const run = async (err: unknown) => {
      const t = build();
      t.accounts.verifyLogin.mockRejectedValue(err);
      await expect(
        t.service.testChainAccount({ username: '0865701903', password: 'p' }, actorOf(AuthRole.SUPER_ADMIN)),
      ).rejects.toBe(err);
      return firstEntry(t.audit.record).after;
    };
    expect(await run(new ErrorException({ code: ErrorCode.DQG_LOGIN_FAILED, message: 'sai' }))).toMatchObject({
      result: 'fail',
    });
    expect(await run(new ErrorException({ code: ErrorCode.DRUG_SOURCE_UNAVAILABLE, message: 'mạng' }))).toMatchObject({
      result: 'error',
    });
  });

  it('matchesCurrent: trùng tài khoản chuỗi hiện tại → true; khác hoặc chưa có tài khoản → false', async () => {
    const same = build();
    await same.service.testChainAccount({ username: '0865701903', password: 'p' }, actorOf(AuthRole.SUPER_ADMIN));
    expect(firstEntry(same.audit.record).after).toMatchObject({ matchesCurrent: true });

    const other = build();
    await other.service.testChainAccount({ username: '0900000000', password: 'p' }, actorOf(AuthRole.SUPER_ADMIN));
    expect(firstEntry(other.audit.record).after).toMatchObject({ matchesCurrent: false });

    const none = build({ chain: null });
    await none.service.testChainAccount({ username: '0865701903', password: 'p' }, actorOf(AuthRole.SUPER_ADMIN));
    expect(firstEntry(none.audit.record).after).toMatchObject({ matchesCurrent: false });
    expect(JSON.stringify(same.audit.record.mock.calls)).not.toContain('0865701903');
  });

  it('ghi nhật ký lỗi không che lỗi gốc, cũng không làm thành công thành lỗi', async () => {
    const bad = build();
    bad.accounts.verifyLogin.mockRejectedValue(new Error('gốc'));
    bad.audit.record.mockRejectedValue(new Error('audit hỏng'));
    await expect(
      bad.service.testChainAccount({ username: 'a', password: 'b' }, actorOf(AuthRole.SUPER_ADMIN)),
    ).rejects.toThrow('gốc');

    const ok = build();
    ok.audit.record.mockRejectedValue(new Error('audit hỏng'));
    await expect(
      ok.service.testChainAccount({ username: 'a', password: 'b' }, actorOf(AuthRole.SUPER_ADMIN)),
    ).resolves.toEqual({ ok: true });
  });
});

describe('DqgConnectionService.connect()', () => {
  it('chưa có tài khoản chuỗi → DQG_CHAIN_ACCOUNT_MISSING', async () => {
    const { service } = build({ chain: null });
    await expect(service.connect(BRANCH, connectDto, actorOf(AuthRole.SUPER_ADMIN))).rejects.toMatchObject({
      errorCode: ErrorCode.DQG_CHAIN_ACCOUNT_MISSING,
    });
  });

  it('không còn gọi upsert tài khoản dù DTO có gửi username/password (DTO đã bỏ field)', async () => {
    const { service, accounts } = build({ chain: null });
    const dto = { ...(connectDto as object), username: 'x', password: 'y' } as never;
    await expect(service.connect(BRANCH, dto, actorOf(AuthRole.SUPER_ADMIN))).rejects.toMatchObject({
      errorCode: ErrorCode.DQG_CHAIN_ACCOUNT_MISSING,
    });
    expect(accounts.upsert).not.toHaveBeenCalled();
  });
});

describe('DqgConnectionService.list() canManage', () => {
  it('SUPER_ADMIN true, ADMIN false; chưa có tài khoản chuỗi → chainAccount null', async () => {
    const { service } = build({ chain: null });
    const sa = await service.list(actorOf(AuthRole.SUPER_ADMIN));
    expect(sa.canManage).toBe(true);
    expect(sa.chainAccount).toBeNull();
    const admin = await service.list({ user: { userId: 'u2', role: AuthRole.ADMIN, branchId: null } } as never);
    expect(admin.canManage).toBe(false);
  });
});

describe('DqgConnectionService.list() username đầy đủ', () => {
  it('chỉ SUPER_ADMIN có chainAccount.username; vai trò khác chỉ có usernameMasked', async () => {
    const { service } = build();
    const sa = await service.list(actorOf(AuthRole.SUPER_ADMIN));
    expect(sa.chainAccount).toMatchObject({ username: '0865701903', usernameMasked: '08******03' });
    const admin = await service.list({ user: { userId: 'u2', role: AuthRole.ADMIN, branchId: null } } as never);
    expect(admin.chainAccount).toMatchObject({ usernameMasked: '08******03' });
    expect(admin.chainAccount).not.toHaveProperty('username');
    expect(JSON.stringify(admin)).not.toContain('0865701903');
  });
});
