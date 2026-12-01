import { Prisma } from '@prisma/client';
import { ErrorCode } from 'src/common/types/error-code';
import { DqgAccountService } from './dqg-account.service';

jest.mock('src/common/databases/advisory-lock', () => ({ lockAdvisoryKeys: jest.fn().mockResolvedValue(undefined) }));

function build(opts: { duplicate?: boolean; inFlight?: number }) {
  const tx = {
    dqgAccount: {
      findFirst: jest.fn().mockResolvedValue(opts.duplicate ? { id: 'other' } : null),
      update: jest.fn().mockResolvedValue({ id: 'acc-1', username: '0865701903', kind: 'CHAIN' }),
    },
    dqgSubmission: { count: jest.fn().mockResolvedValue(opts.inFlight ?? 0) },
  };
  const prisma = { $transaction: jest.fn((cb: (t: typeof tx) => unknown) => Promise.resolve(cb(tx))) };
  const http = { testLogin: jest.fn().mockResolvedValue(undefined), invalidateToken: jest.fn() };
  const crypto = { encrypt: jest.fn().mockReturnValue('enc') };
  const service = new DqgAccountService(prisma as never, http as never, crypto as never);
  return { service, http, tx };
}

describe('DqgAccountService.changeChainUsername()', () => {
  it('còn phiếu SENDING/ACCEPTED → 1627, không huỷ token', async () => {
    const { service, http } = build({ inFlight: 2 });
    await expect(service.changeChainUsername('acc-1', '0865701903', 'pw', 'u')).rejects.toMatchObject({
      errorCode: ErrorCode.DQG_CHAIN_ACCOUNT_IN_FLIGHT,
    });
    expect(http.invalidateToken).not.toHaveBeenCalled();
  });

  it('trùng username tài khoản khác → 1621', async () => {
    const { service } = build({ duplicate: true });
    await expect(service.changeChainUsername('acc-1', '0865701903', 'pw', 'u')).rejects.toMatchObject({
      errorCode: ErrorCode.DQG_CHAIN_ACCOUNT_EXISTS,
    });
  });

  it('thành công → cập nhật và gọi invalidateToken', async () => {
    const { service, http, tx } = build({});
    await service.changeChainUsername('acc-1', '0865701903', 'pw', 'u');
    expect(tx.dqgAccount.update).toHaveBeenCalled();
    expect(http.invalidateToken).toHaveBeenCalledWith('acc-1');
  });
});

describe('DqgAccountService.upsert() P2002', () => {
  it('tạo mới đụng unique username (retail cũ trùng tên) → 1621, không 500', async () => {
    const tx = {
      dqgAccount: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Unique', { code: 'P2002', clientVersion: 'x' })),
      },
    };
    const prisma = { $transaction: jest.fn((cb: (t: typeof tx) => unknown) => Promise.resolve(cb(tx))) };
    const http = { testLogin: jest.fn().mockResolvedValue(undefined), invalidateToken: jest.fn() };
    const service = new DqgAccountService(prisma as never, http as never, { encrypt: () => 'enc' } as never);
    await expect(service.upsert('CHAIN' as never, '0865701903', 'pw', 'u')).rejects.toMatchObject({
      errorCode: ErrorCode.DQG_CHAIN_ACCOUNT_EXISTS,
    });
  });
});
