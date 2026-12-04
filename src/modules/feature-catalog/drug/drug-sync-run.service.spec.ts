import { DrugSyncRunService } from './drug-sync-run.service';

jest.mock('src/common/databases/advisory-lock', () => ({ lockAdvisoryKeys: jest.fn().mockResolvedValue(undefined) }));

const DAY = 86_400_000;

interface RunOpts {
  id?: string;
  kind?: 'FULL' | 'UNITS';
  parentRunId?: string | null;
  conflicts?: number;
}

/** Run đã SUCCEEDED, quá hạn giữ 30 ngày; `latestId` là đợt thuốc mới nhất; không còn dòng items/snapshot. */
function build(opts: RunOpts, latestId: string) {
  const run = {
    id: opts.id ?? 'r1',
    kind: opts.kind ?? 'FULL',
    parentRunId: opts.parentRunId ?? null,
    status: 'SUCCEEDED',
    finishedAt: new Date(Date.now() - 60 * DAY),
    warnings: [],
    donePages: [],
    conflictsNew: opts.conflicts ?? 0,
    conflictsCarried: 0,
    conflictsAutoClosed: 0,
  };
  const prisma = {
    drugSyncRun: {
      findUnique: jest.fn().mockResolvedValue(run),
      findFirst: jest.fn().mockResolvedValue({ id: latestId }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    drugSyncRunConflict: { count: jest.fn().mockResolvedValue(0) },
    drugSyncRunItem: { count: jest.fn().mockResolvedValue(0) },
    $queryRaw: jest.fn().mockResolvedValue([{ n: 0n }]),
  };
  const settings = { get: jest.fn().mockResolvedValue({ syncHistoryRetentionDays: 30 }) };
  return new DrugSyncRunService(prisma as never, {} as never, settings as never, {} as never);
}

describe('DrugSyncRunService.get() cờ đã dọn', () => {
  it('đợt cũ chưa từng có xung đột: conflictsPurged=false', async () => {
    const view = await build({ conflicts: 0 }, 'latest').get('r1');
    expect(view.conflictsPurged).toBe(false);
  });

  it('đợt cũ từng có xung đột, hết dòng, quá hạn: conflictsPurged=true', async () => {
    const view = await build({ conflicts: 3 }, 'latest').get('r1');
    expect(view.conflictsPurged).toBe(true);
  });

  it('đợt con của đợt thuốc mới nhất: itemsPurged=false', async () => {
    const view = await build({ id: 'c1', kind: 'UNITS', parentRunId: 'latest' }, 'latest').get('c1');
    expect(view.itemsPurged).toBe(false);
  });

  it('đợt con của đợt cũ: itemsPurged=true', async () => {
    const view = await build({ id: 'c1', kind: 'UNITS', parentRunId: 'old' }, 'latest').get('c1');
    expect(view.itemsPurged).toBe(true);
  });
});

/** `items()` của đợt đơn vị: `unmapped` = mã chưa ghép hiện tại, `mappingGroups` = đếm theo cột unitMapping. */
function buildItems(opts: {
  kind?: 'DRUGS' | 'UNITS';
  unmapped?: string[];
  mappingGroups?: { unitMapping: 'LINKED' | 'CREATED'; _count: { _all: number } }[];
  run?: { unitsLinked: number | null; unitsCreated: number | null };
}) {
  const prisma = {
    drugSyncRun: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'r1', kind: opts.kind ?? 'UNITS', unitsLinked: 0, unitsCreated: 0, ...opts.run }),
    },
    drugSyncRunItem: {
      findMany: jest.fn<Promise<never[]>, [{ where: Record<string, unknown> }]>().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn((arg: { by: string[] }) =>
        Promise.resolve(arg.by[0] === 'unitMapping' ? (opts.mappingGroups ?? []) : []),
      ),
    },
    nationalUnit: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue((opts.unmapped ?? []).map((code) => ({ code }))),
  };
  const service = new DrugSyncRunService(prisma as never, {} as never, {} as never, {} as never);
  return { service, prisma };
}

const q = (mapping?: 'LINKED' | 'CREATED' | 'UNMAPPED') => ({ page: 1, limit: 20, mapping }) as never;

describe('DrugSyncRunService.items() lọc theo nguồn ghép đơn vị', () => {
  it('LINKED/CREATED lọc theo cột unitMapping, chỉ entity UNIT', async () => {
    const { service, prisma } = buildItems({});
    await service.items('r1', q('LINKED'));
    expect(prisma.drugSyncRunItem.findMany.mock.calls[0][0].where).toMatchObject({
      runId: 'r1',
      entity: 'UNIT',
      unitMapping: 'LINKED',
    });
  });

  it('UNMAPPED lọc theo mã đơn vị quốc gia hiện chưa ghép', async () => {
    const { service, prisma } = buildItems({ unmapped: ['A', 'B'] });
    const res = await service.items('r1', q('UNMAPPED'));
    expect(prisma.drugSyncRunItem.findMany.mock.calls[0][0].where).toMatchObject({
      entity: 'UNIT',
      code: { in: ['A', 'B'] },
    });
    expect(res.unitMappingCounts?.UNMAPPED).toBe(2);
  });

  it('số đếm 3 mục và đợt có lịch sử: unitMappingTracked=true', async () => {
    const { service } = buildItems({
      unmapped: ['A'],
      mappingGroups: [
        { unitMapping: 'LINKED', _count: { _all: 3 } },
        { unitMapping: 'CREATED', _count: { _all: 2 } },
      ],
    });
    const res = await service.items('r1', q());
    expect(res.unitMappingCounts).toEqual({ LINKED: 3, CREATED: 2, UNMAPPED: 1 });
    expect(res.unitMappingTracked).toBe(true);
  });

  it('đợt cũ (cột null) nhưng run ghi đã ghép/tạo: unitMappingTracked=false', async () => {
    const { service } = buildItems({ run: { unitsLinked: 2, unitsCreated: 1 } });
    const res = await service.items('r1', q());
    expect(res.unitMappingCounts).toEqual({ LINKED: 0, CREATED: 0, UNMAPPED: 0 });
    expect(res.unitMappingTracked).toBe(false);
  });

  it('đợt không ghép/tạo gì: unitMappingTracked=true', async () => {
    const { service } = buildItems({ run: { unitsLinked: 0, unitsCreated: 0 } });
    expect((await service.items('r1', q())).unitMappingTracked).toBe(true);
  });

  it('đợt thuốc: không truy vấn unmapped/groupBy unitMapping, số đếm null', async () => {
    const { service, prisma } = buildItems({ kind: 'DRUGS' });
    const res = await service.items('r1', q());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.drugSyncRunItem.groupBy.mock.calls.map((c) => c[0].by[0])).toEqual(['action']);
    expect(res.unitMappingCounts).toBeNull();
    expect(res.unitMappingTracked).toBe(true);
  });
});

describe('DrugSyncRunService.create() kiểm tra kết nối lúc bắt đầu', () => {
  function buildCreate(reachable: () => Promise<void>) {
    const tx = {
      drugSyncRun: { count: jest.fn().mockResolvedValue(0), create: jest.fn().mockResolvedValue({ id: 'r1' }) },
      drugSyncItem: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    const prisma = { $transaction: jest.fn((cb: (t: typeof tx) => unknown) => Promise.resolve(cb(tx))) };
    const accounts = { assertChainReachable: jest.fn(reachable) };
    const service = new DrugSyncRunService(prisma as never, {} as never, {} as never, accounts as never);
    return { service, prisma, accounts };
  }

  it('người bấm: mất kết nối → báo lỗi ngay, không tạo đợt', async () => {
    const { service, prisma, accounts } = buildCreate(() => Promise.reject(new Error('Không gọi được CSDL Dược')));
    await expect(service.create({ kind: 'INCREMENTAL' } as never, 'user-1')).rejects.toThrow(
      'Không gọi được CSDL Dược',
    );
    expect(accounts.assertChainReachable).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('người bấm: kết nối ổn → tạo đợt', async () => {
    const { service, accounts } = buildCreate(() => Promise.resolve());
    await expect(service.create({ kind: 'UNITS' } as never, 'user-1')).resolves.toEqual({ runId: 'r1' });
    expect(accounts.assertChainReachable).toHaveBeenCalledTimes(1);
  });

  it('đợt do lịch tự động (createdBy null): không kiểm tra trước, lỗi để ghi vào lịch sử như thường', async () => {
    const { service, accounts } = buildCreate(() => Promise.reject(new Error('không được gọi')));
    await expect(service.create({ kind: 'INCREMENTAL' } as never, null)).resolves.toEqual({ runId: 'r1' });
    expect(accounts.assertChainReachable).not.toHaveBeenCalled();
  });
});

describe('DrugSyncRunService.warnings()', () => {
  it('trả từ bảng cảnh báo, phân trang, lọc search', async () => {
    const at = new Date();
    const prisma = {
      drugSyncRun: { findUnique: jest.fn().mockResolvedValue({ id: 'r1' }) },
      drugSyncRunWarning: {
        findMany: jest.fn().mockResolvedValue([{ id: 5n, message: 'A', createdAt: at }]),
        count: jest.fn().mockResolvedValue(450),
      },
    };
    const svc = new DrugSyncRunService(prisma as never, {} as never, {} as never, {} as never);
    const res = await svc.warnings('r1', { page: 2, limit: 100, search: ' a ' });
    expect(res).toEqual({
      hits: [{ id: '5', message: 'A', createdAt: at }],
      total: 450,
      page: 2,
      totalPages: 5,
      limit: 100,
    });
    expect(prisma.drugSyncRunWarning.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 100,
        take: 100,
        where: { runId: 'r1', message: { contains: 'a', mode: 'insensitive' } },
      }),
    );
  });
});
