import { AuthRole } from 'src/common/types/common.enum';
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
    upsert: jest.fn().mockResolvedValue(chainView),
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

const connectDto = { connectionType: 'chain', practiceLicenseCode: 'GCN-1', pushOpeningBalance: false } as never;

describe('DqgConnectionService: chỉ SUPER_ADMIN được ghi kết nối', () => {
  it.each([
    [
      'PUT chain-account',
      (s: DqgConnectionService) => s.updateChainAccount({ username: 'a', password: 'b' }, actorOf(AuthRole.ADMIN)),
    ],
    [
      'POST chain-account/test',
      (s: DqgConnectionService) => s.testChainAccount({ username: 'a', password: 'b' }, actorOf(AuthRole.ADMIN)),
    ],
    ['POST connections/:branchId', (s: DqgConnectionService) => s.connect(BRANCH, connectDto, actorOf(AuthRole.ADMIN))],
    ['DELETE connections/:branchId', (s: DqgConnectionService) => s.disconnect(BRANCH, actorOf(AuthRole.ADMIN))],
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
      { username: '0865701903', password: 'pw' },
      actorOf(AuthRole.SUPER_ADMIN),
    );
    expect(accounts.upsert).toHaveBeenCalledWith('CHAIN', '0865701903', 'pw', 'u1');
    expect(audit.record).toHaveBeenCalled();
    expect(result).toMatchObject({ usernameMasked: '08******03', branchCount: 2 });
    expect(result).not.toHaveProperty('password');
  });

  it('đã có, cùng username → chỉ đổi mật khẩu', async () => {
    const { service, accounts } = build();
    await service.updateChainAccount({ username: '0865701903', password: 'pw2' }, actorOf(AuthRole.SUPER_ADMIN));
    expect(accounts.changePassword).toHaveBeenCalledWith('acc-1', 'pw2', 'u1');
    expect(accounts.upsert).not.toHaveBeenCalled();
  });

  it('đã có, khác username → đổi tài khoản', async () => {
    const { service, accounts } = build();
    await service.updateChainAccount({ username: '0999999999', password: 'pw' }, actorOf(AuthRole.SUPER_ADMIN));
    expect(accounts.changeChainUsername).toHaveBeenCalledWith('acc-1', '0999999999', 'pw', 'u1');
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
    const prisma = { dqgAccount: { create: jest.fn(), update: jest.fn() } };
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
