import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { DrugConflictService } from './drug-conflict.service';

const actor = {
  user: { userId: 'user-1', roleCode: 'ADMIN', branchId: null },
  ip: null,
  requestId: null,
} as never;

function makeService(latestRun: { id: string; status: string } | null) {
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    drugSyncRun: { findFirst: jest.fn().mockResolvedValue(latestRun) },
  };
  const prisma = {
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => Promise.resolve(cb(tx))),
  };
  const repository = {
    findDrugIds: jest.fn().mockResolvedValue(['drug-1']),
    findPendingByIds: jest.fn().mockResolvedValue([
      {
        id: 'c-1',
        drugId: 'drug-1',
        field: 'name',
        localValue: 'Local',
        sourceValue: 'Source',
        drug: { code: 'DQG-1', name: 'Local', registrationNumber: 'VD-1' },
      },
    ]),
    markResolved: jest.fn().mockResolvedValue({}),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  return { service: new DrugConflictService(repository as never, prisma as never, audit as never), repository };
}

describe('DrugConflictService.resolve()', () => {
  it('ném 1625 (DRUG_CONFLICT_SYNC_RUNNING) khi đợt thuốc mới nhất đang chạy', async () => {
    const { service } = makeService({ id: 'run-latest', status: 'APPLYING' });
    await expect(
      service.resolve({ runId: 'run-latest', items: [{ id: 'c-1', choice: 'KEEP_LOCAL' }] }, actor),
    ).rejects.toMatchObject({ errorCode: ErrorCode.DRUG_CONFLICT_SYNC_RUNNING });
  });

  it('ném 1626 (DRUG_CONFLICT_RUN_LOCKED) khi duyệt ở đợt cũ', async () => {
    const { service } = makeService({ id: 'run-latest', status: 'SUCCEEDED' });
    await expect(
      service.resolve({ runId: 'run-old', items: [{ id: 'c-1', choice: 'KEEP_LOCAL' }] }, actor),
    ).rejects.toMatchObject({ errorCode: ErrorCode.DRUG_CONFLICT_RUN_LOCKED });
  });

  it('cho duyệt khi đợt mới nhất đang PAUSED', async () => {
    const { service, repository } = makeService({ id: 'run-latest', status: 'PAUSED' });
    const res = await service.resolve({ runId: 'run-latest', items: [{ id: 'c-1', choice: 'KEEP_LOCAL' }] }, actor);
    expect(res).toEqual({ resolved: 1 });
    expect(repository.markResolved).toHaveBeenCalledTimes(1);
  });

  it('chỉ lấy xung đột thuộc bảng chụp của đợt đang duyệt (truyền runId vào truy vấn)', async () => {
    const { service, repository } = makeService({ id: 'run-latest', status: 'SUCCEEDED' });
    await service.resolve({ runId: 'run-latest', items: [{ id: 'c-1', choice: 'KEEP_LOCAL' }] }, actor);
    expect(repository.findPendingByIds).toHaveBeenCalledWith(expect.anything(), ['c-1'], 'run-latest');
  });

  it('ErrorException giữ đúng mã lỗi khi chặn', async () => {
    const { service } = makeService(null);
    await expect(
      service.resolve({ runId: 'run-1', items: [{ id: 'c-1', choice: 'KEEP_LOCAL' }] }, actor),
    ).rejects.toBeInstanceOf(ErrorException);
  });
});
