import { PrismaClient } from '@prisma/client';
import type { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorCode } from 'src/common/types/error-code';
import { CsdlDuocHttpError } from 'src/providers/csdl-duoc/csdl-duoc-http.client';
import { createTestPrisma, resetSchema } from 'src/test-support/db-test';
import { DrugSyncRunService } from './drug-sync-run.service';
import { DrugSyncWorker } from './drug-sync.worker';
import { WarningSink } from './drug-sync.shared';

/** Mất kết nối giữa chừng: đợt thuốc do người bấm tự tạm dừng (SQL thật), "Tiếp tục" xoá lý do và trả đúng bước. */
describe('Đồng bộ CSDL Dược: mất kết nối (db)', () => {
  let prisma: PrismaClient;
  let worker: DrugSyncWorker;
  let runs: DrugSyncRunService;
  const snapshotQuietly = jest.fn().mockResolvedValue(undefined);
  const assertChainReachable = jest.fn().mockResolvedValue(undefined);

  beforeAll(async () => {
    prisma = await createTestPrisma();
    const p = prisma as unknown as PrismaService;
    worker = new DrugSyncWorker(
      p,
      {} as never,
      {} as never,
      {} as never,
      { snapshotQuietly } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    runs = new DrugSyncRunService(
      p,
      {} as never,
      { get: jest.fn().mockResolvedValue({ syncHistoryRetentionDays: 30 }) } as never,
      { assertChainReachable } as never,
    );
  });
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => {
    await resetSchema(prisma);
    snapshotQuietly.mockClear();
    assertChainReachable.mockReset().mockResolvedValue(undefined);
  });

  const pause = (run: Awaited<ReturnType<typeof prisma.drugSyncRun.create>>) =>
    (worker as unknown as { pauseOnConnectionLoss: (...a: unknown[]) => Promise<void> }).pauseOnConnectionLoss(
      run,
      new CsdlDuocHttpError('Không gọi được CSDL Dược (https://x)'),
      new WarningSink(),
      Promise.resolve(),
    );

  it('đang tải (FETCHING) mất kết nối → PAUSED, nhớ bước, lưu lý do', async () => {
    const run = await prisma.drugSyncRun.create({
      data: {
        kind: 'FULL',
        status: 'FETCHING',
        createdBy: '11111111-1111-4111-8111-111111111111',
        startedAt: new Date(),
        heartbeatAt: new Date(),
      },
    });
    await pause(run);

    const after = await prisma.drugSyncRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe('PAUSED');
    expect(after.resumeStatus).toBe('FETCHING');
    expect(after.pausedAt).not.toBeNull();
    expect(after.heartbeatAt).toBeNull();
    expect(after.finishedAt).toBeNull();
    expect(after.error).toContain('Mất kết nối CSDL Dược');
    expect(after.error).toContain('Tiếp tục');
    expect(snapshotQuietly).toHaveBeenCalledWith(run.id);
  });

  it('bấm Tiếp tục: về lại FETCHING, xoá lý do tạm dừng, worker nhặt lại được', async () => {
    const run = await prisma.drugSyncRun.create({
      data: {
        kind: 'INCREMENTAL',
        status: 'FETCHING',
        createdBy: '11111111-1111-4111-8111-111111111111',
        heartbeatAt: new Date(),
      },
    });
    await pause(run);
    await runs.resume(run.id);
    const after = await prisma.drugSyncRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe('FETCHING');
    expect(after.resumeStatus).toBeNull();
    expect(after.pausedAt).toBeNull();
    expect(after.heartbeatAt).toBeNull(); // heartbeat rỗng = worker nhặt lại ngay
    expect(after.error).toBeNull();
  });

  it('bấm Tiếp tục khi tài khoản đã mất/hỏng: báo lỗi, đợt vẫn PAUSED (giữ bước và lý do)', async () => {
    const run = await prisma.drugSyncRun.create({
      data: {
        kind: 'INCREMENTAL',
        status: 'FETCHING',
        createdBy: '11111111-1111-4111-8111-111111111111',
        heartbeatAt: new Date(),
      },
    });
    await pause(run);
    assertChainReachable.mockRejectedValue(new Error('Chưa có tài khoản'));
    await expect(runs.resume(run.id)).rejects.toThrow('Chưa có tài khoản');
    const after = await prisma.drugSyncRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe('PAUSED');
    expect(after.resumeStatus).toBe('FETCHING');
    expect(after.error).toContain('Mất kết nối CSDL Dược');
  });

  it('đợt không phải PAUSED: vẫn báo sai trạng thái (không gọi kiểm tra tài khoản)', async () => {
    const run = await prisma.drugSyncRun.create({
      data: { kind: 'FULL', status: 'SUCCEEDED', finishedAt: new Date() },
    });
    await expect(runs.resume(run.id)).rejects.toMatchObject({ errorCode: ErrorCode.DRUG_SYNC_RUN_STATE_INVALID });
    expect(assertChainReachable).not.toHaveBeenCalled();
  });

  it('đợt đã bị huỷ ngay lúc đó: không bị kéo sang PAUSED', async () => {
    const run = await prisma.drugSyncRun.create({
      data: {
        kind: 'FULL',
        status: 'CANCELLED',
        createdBy: '11111111-1111-4111-8111-111111111111',
        finishedAt: new Date(),
      },
    });
    await pause(run);
    expect((await prisma.drugSyncRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('CANCELLED');
  });
});
