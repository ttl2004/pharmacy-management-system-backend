import { DrugSyncRunService } from './drug-sync-run.service';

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
  return new DrugSyncRunService(prisma as never, {} as never, settings as never);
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
