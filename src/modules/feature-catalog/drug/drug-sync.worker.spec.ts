import { DrugSyncWorker, mergeDonePages } from './drug-sync.worker';
import { RunInterruptedError, WarningSink } from './drug-sync.shared';

jest.mock('src/common/databases/advisory-lock', () => ({ lockAdvisoryKeys: jest.fn().mockResolvedValue(undefined) }));

type UpdateArg = { data: { heartbeatAt?: Date | null } };
type Status = 'FETCHING' | 'APPLYING' | 'PAUSED' | 'CANCELLED' | 'SUCCEEDED' | 'FAILED';

/** `statuses`: các lần đọc status liên tiếp (lần cuối lặp lại); `count`: kết quả updateMany đặt heartbeat NULL / FAILED. */
function build(statuses: Status[], count = 1) {
  const reads = [...statuses];
  const prisma = {
    drugSyncRun: {
      findUnique: jest.fn(() => Promise.resolve({ status: reads.length > 1 ? reads.shift() : reads[0] })),
      updateMany: jest.fn<Promise<{ count: number }>, [UpdateArg]>().mockResolvedValue({ count }),
    },
    drugSyncItem: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  const apply = { snapshotQuietly: jest.fn().mockResolvedValue(undefined) };
  const worker = new DrugSyncWorker(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    apply as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { worker, prisma, apply };
}

const heartbeatNull = (prisma: ReturnType<typeof build>['prisma']) =>
  prisma.drugSyncRun.updateMany.mock.calls.filter(([arg]) => arg.data.heartbeatAt === null);

describe('DrugSyncWorker.settleInterrupted()', () => {
  it('PAUSED: giữ bảng tạm, chụp snapshot', async () => {
    const { worker, prisma, apply } = build(['PAUSED']);
    await worker.settleInterrupted('r1', 'FULL', new WarningSink());
    expect(prisma.drugSyncItem.deleteMany).not.toHaveBeenCalled();
    expect(apply.snapshotQuietly).toHaveBeenCalledWith('r1');
  });

  it('đã tiếp tục: heartbeatAt NULL, không clearStaging', async () => {
    const { worker, prisma } = build(['FETCHING'], 1);
    await worker.settleInterrupted('r1', 'FULL', new WarningSink());
    expect(heartbeatNull(prisma)).toHaveLength(1);
    expect(prisma.drugSyncItem.deleteMany).not.toHaveBeenCalled();
  });

  it('đợi heartbeat đang gửi dở trước khi ghi NULL', async () => {
    const { worker, prisma } = build(['FETCHING'], 1);
    const order: string[] = [];
    let release!: () => void;
    const beat = new Promise<void>((resolve) => (release = resolve)).then(() => void order.push('beat'));
    prisma.drugSyncRun.updateMany.mockImplementation(({ data }) => {
      if (data.heartbeatAt === null) order.push('null');
      return Promise.resolve({ count: 1 });
    });
    const settled = worker.settleInterrupted('r1', 'FULL', new WarningSink(), beat);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual([]);
    release();
    await settled;
    expect(order).toEqual(['beat', 'null']);
  });

  it('CANCELLED: clearStaging + snapshot', async () => {
    const { worker, prisma, apply } = build(['CANCELLED']);
    await worker.settleInterrupted('r1', 'FULL', new WarningSink());
    expect(prisma.drugSyncItem.deleteMany).toHaveBeenCalledWith({ where: { runId: 'r1' } });
    expect(apply.snapshotQuietly).toHaveBeenCalledWith('r1');
  });

  it('đã tiếp tục nhưng updateMany count=0 và đọc lại là CANCELLED: clearStaging (N1)', async () => {
    const { worker, prisma, apply } = build(['FETCHING', 'CANCELLED'], 0);
    await worker.settleInterrupted('r1', 'FULL', new WarningSink());
    expect(prisma.drugSyncItem.deleteMany).toHaveBeenCalledWith({ where: { runId: 'r1' } });
    expect(apply.snapshotQuietly).toHaveBeenCalledWith('r1');
  });

  it('đã tiếp tục, count=0 nhưng đọc lại là PAUSED: giữ bảng tạm', async () => {
    const { worker, prisma } = build(['FETCHING', 'PAUSED'], 0);
    await worker.settleInterrupted('r1', 'FULL', new WarningSink());
    expect(prisma.drugSyncItem.deleteMany).not.toHaveBeenCalled();
  });

  it('run UNITS bị huỷ: dọn bảng tạm, không chụp snapshot', async () => {
    const { worker, apply } = build(['CANCELLED']);
    await worker.settleInterrupted('r1', 'UNITS', new WarningSink());
    expect(apply.snapshotQuietly).not.toHaveBeenCalled();
  });
});

describe('DrugSyncWorker.markFailed()', () => {
  const call = (worker: DrugSyncWorker) =>
    (worker as unknown as { markFailed: (...a: unknown[]) => Promise<void> }).markFailed(
      'r1',
      new Error('x'),
      new WarningSink(),
    );

  it('run đã CANCELLED (updateMany count=0): dọn bảng tạm', async () => {
    const { worker, prisma } = build(['CANCELLED'], 0);
    await call(worker);
    expect(prisma.drugSyncItem.deleteMany).toHaveBeenCalled();
  });

  it('đổi được sang FAILED: giữ bảng tạm để resume', async () => {
    const { worker, prisma } = build(['FETCHING'], 1);
    await call(worker);
    expect(prisma.drugSyncItem.deleteMany).not.toHaveBeenCalled();
  });
});

describe('mergeDonePages()', () => {
  it('đợt cũ: cột rỗng + bảng tạm trang 1-4 → coi 1-4 xong và cần ghi lại cột', () => {
    expect(mergeDonePages([], [3, 1, 2, 4])).toEqual({ pages: [1, 2, 3, 4], derived: true });
  });

  it('lần sau cột đã [1..6] và bảng tạm trùng: không suy lại, không trùng', () => {
    expect(mergeDonePages([1, 2, 3, 4, 5, 6], [1, 2, 3, 4])).toEqual({ pages: [1, 2, 3, 4, 5, 6], derived: false });
  });

  it('cột chỉ có trang mới, bảng tạm có trang cũ → hợp đủ (T1 tạm dừng lần 2)', () => {
    expect(mergeDonePages([5, 6], [1, 2, 3, 4, 5, 6])).toEqual({ pages: [1, 2, 3, 4, 5, 6], derived: true });
  });
});

describe('DrugSyncWorker.recordUnits()', () => {
  it('ghi unitMapping của từng đơn vị vào run item', async () => {
    const createMany = jest
      .fn<Promise<{ count: number }>, [{ data: { code: string; unitMapping: string | null }[] }]>()
      .mockResolvedValue({ count: 3 });
    const tx = {
      drugSyncRun: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      drugSyncRunItem: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }), createMany },
    };
    const prisma = { $transaction: (fn: (t: typeof tx) => Promise<void>) => fn(tx) };
    const worker = new DrugSyncWorker(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const outcome = {
      units: { total: 3, inserted: 0, updated: 0, unchanged: 3, deactivated: 0 },
      seeded: { linked: 1, created: 1, linkedCodes: ['A'], createdCodes: ['B'] },
      unitItems: [
        { code: 'A', action: 'UNCHANGED', unitMapping: 'LINKED' },
        { code: 'B', action: 'UNCHANGED', unitMapping: 'CREATED' },
        { code: 'C', action: 'UNCHANGED' },
      ],
    };
    await (worker as never as { recordUnits: (id: string, o: unknown) => Promise<void> }).recordUnits('r1', outcome);
    const { data } = createMany.mock.calls[0][0];
    expect(data.map((d) => [d.code, d.unitMapping])).toEqual([
      ['A', 'LINKED'],
      ['B', 'CREATED'],
      ['C', null],
    ]);
  });

  it('có tx ngoài: ghi trong tx đó, không mở transaction mới; run không còn FETCHING thì ném RunInterruptedError', async () => {
    const tx = {
      drugSyncRun: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      drugSyncRunItem: { deleteMany: jest.fn(), createMany: jest.fn() },
    };
    const prisma = { $transaction: jest.fn() };
    const worker = new DrugSyncWorker(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const outcome = {
      units: { total: 0, inserted: 0, updated: 0, unchanged: 0, deactivated: 0 },
      seeded: { linked: 0, created: 0, linkedCodes: [], createdCodes: [] },
      unitItems: [],
    };
    const call = (
      worker as never as { recordUnits: (id: string, o: unknown, t: unknown) => Promise<void> }
    ).recordUnits('r1', outcome, tx);
    await expect(call).rejects.toBeInstanceOf(RunInterruptedError);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.drugSyncRunItem.createMany).not.toHaveBeenCalled();
  });
});
