import { PrismaClient } from '@prisma/client';
import type { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import type { ErrorException } from 'src/common/exceptions/error.exception';
import { AuthRole } from 'src/common/types/common.enum';
import { ErrorCode } from 'src/common/types/error-code';
import { createTestPrisma, resetSchema } from 'src/test-support/db-test';
import { DqgConnectionService } from './dqg-connection.service';

/** Xoá tài khoản chuỗi trên PostgreSQL thật: chặn khi còn chi nhánh đang kết nối, giữ lịch sử khi chi nhánh đã ngắt. */
describe('DqgConnectionService.deleteChainAccount() (db)', () => {
  let prisma: PrismaClient;
  let service: DqgConnectionService;
  const record = jest.fn();
  const forgetToken = jest.fn();
  const superAdmin = { user: { userId: 'u1', role: AuthRole.SUPER_ADMIN, branchId: null } } as unknown as RequestActor;
  const code = async (p: Promise<unknown>) => ((await p.catch((e: ErrorException) => e)) as ErrorException).errorCode;

  beforeAll(async () => {
    prisma = await createTestPrisma();
    const accounts = {
      getChainAccount: async () => {
        const a = await prisma.dqgAccount.findFirst({ where: { kind: 'CHAIN' } });
        return a && { ...a, usernameMasked: '08******03' };
      },
      forgetToken,
    };
    service = new DqgConnectionService(
      prisma as unknown as PrismaService,
      accounts as never,
      {} as never,
      {} as never,
      { record } as never,
    );
  });
  afterAll(async () => prisma.$disconnect());

  let accountId: string;
  let branchA: string;
  let branchB: string;

  beforeEach(async () => {
    await resetSchema(prisma);
    record.mockReset();
    forgetToken.mockReset();
    accountId = (
      await prisma.dqgAccount.create({ data: { kind: 'CHAIN', username: '0865701903', passwordEnc: Buffer.from('x') } })
    ).id;
    branchA = (
      await prisma.branch.create({ data: { code: 'CN01', name: 'Chi nhánh A', phone: '0900000001', address: 'HN' } })
    ).id;
    branchB = (
      await prisma.branch.create({ data: { code: 'CN02', name: 'Chi nhánh B', phone: '0900000002', address: 'HN' } })
    ).id;
  });

  const connect = (branchId: string, extra: { disconnectedAt?: Date; openingSentAt?: Date } = {}) =>
    prisma.branchDqgConnection.create({
      data: { branchId, accountId, connectionType: 'CHAIN', practiceLicenseCode: 'GCN-1', ...extra },
    });

  it('không còn chi nhánh nào dùng → xoá được, ghi nhật ký không kèm tên đầy đủ, quên token', async () => {
    await service.deleteChainAccount(superAdmin);
    expect(await prisma.dqgAccount.count()).toBe(0);
    expect(forgetToken).toHaveBeenCalledWith(accountId);
    expect(record).toHaveBeenCalledTimes(1);
    const entry = (record.mock.calls[0] as [unknown, unknown, Record<string, unknown>[]])[2][0];
    expect(entry).toMatchObject({ event: 'DQG_ACCOUNT.DELETED', entityLabel: '08******03' });
    expect(JSON.stringify(entry)).not.toContain('0865701903');
  });

  it('còn chi nhánh đang kết nối → 1630 kèm số chi nhánh, tài khoản còn nguyên', async () => {
    await connect(branchA);
    await connect(branchB);
    const err = (await service.deleteChainAccount(superAdmin).catch((e: ErrorException) => e)) as ErrorException;
    expect(err.errorCode).toBe(ErrorCode.DQG_CHAIN_ACCOUNT_IN_USE);
    expect(err.message).toContain('2 chi nhánh');
    expect(err.message).toContain('Chi nhánh A');
    expect(await prisma.dqgAccount.count()).toBe(1);
    expect(record).not.toHaveBeenCalled();
  });

  it('chi nhánh đã ngắt kết nối: xoá được, lịch sử (mốc tồn đầu đã gửi) được giữ, accountId về null', async () => {
    const sentAt = new Date('2026-11-30T00:00:00Z');
    await connect(branchA, { disconnectedAt: new Date(), openingSentAt: sentAt });
    await service.deleteChainAccount(superAdmin);
    expect(await prisma.dqgAccount.count()).toBe(0);
    const kept = await prisma.branchDqgConnection.findUniqueOrThrow({ where: { branchId: branchA } });
    expect(kept.accountId).toBeNull();
    expect(kept.openingSentAt?.toISOString()).toBe(sentAt.toISOString());
  });

  it.each(['PAUSED', 'FETCHING'] as const)('còn đợt đồng bộ thuốc %s → 1631, tài khoản còn nguyên', async (status) => {
    await prisma.drugSyncRun.create({ data: { kind: 'FULL', status } });
    expect(await code(service.deleteChainAccount(superAdmin))).toBe(ErrorCode.DQG_CHAIN_ACCOUNT_SYNC_OPEN);
    expect(await prisma.dqgAccount.count()).toBe(1);
  });

  it('đợt đồng bộ đã kết thúc hoặc bị dừng → vẫn xoá được', async () => {
    await prisma.drugSyncRun.createMany({
      data: [
        { kind: 'FULL', status: 'FAILED' },
        { kind: 'INCREMENTAL', status: 'CANCELLED' },
      ],
    });
    await service.deleteChainAccount(superAdmin);
    expect(await prisma.dqgAccount.count()).toBe(0);
  });

  it('còn phiếu đã gửi chưa có kết quả → 1627', async () => {
    await connect(branchA, { disconnectedAt: new Date() });
    await prisma.dqgSubmission.create({
      data: { branchId: branchA, kind: 'STOCK_IN', slot: 'S1', referenceNumber: 'PN1', status: 'ACCEPTED' },
    });
    expect(await code(service.deleteChainAccount(superAdmin))).toBe(ErrorCode.DQG_CHAIN_ACCOUNT_IN_FLIGHT);
    expect(await prisma.dqgAccount.count()).toBe(1);
  });

  it('chưa có tài khoản → 1628; không phải SUPER_ADMIN → từ chối', async () => {
    await prisma.dqgAccount.deleteMany();
    expect(await code(service.deleteChainAccount(superAdmin))).toBe(ErrorCode.DQG_CHAIN_ACCOUNT_MISSING);
    const admin = { user: { userId: 'u2', role: AuthRole.ADMIN, branchId: branchA } } as unknown as RequestActor;
    await expect(service.deleteChainAccount(admin)).rejects.toMatchObject({
      response: { code: ErrorCode.PERMISSION_DENIED },
    });
  });

  it('xoá xong nhập tài khoản mới rồi kết nối lại chi nhánh cũ vẫn giữ mốc tồn đầu', async () => {
    await connect(branchA, { disconnectedAt: new Date(), openingSentAt: new Date('2026-11-30T00:00:00Z') });
    await service.deleteChainAccount(superAdmin);
    const fresh = await prisma.dqgAccount.create({
      data: { kind: 'CHAIN', username: '0999999999', passwordEnc: Buffer.from('y') },
    });
    const reconnected = await prisma.branchDqgConnection.update({
      where: { branchId: branchA },
      data: { accountId: fresh.id, disconnectedAt: null },
    });
    expect(reconnected.accountId).toBe(fresh.id);
    expect(reconnected.openingSentAt).not.toBeNull();
  });
});
