import { DrugSyncApplyService, buildChanges, decide } from './drug-sync-apply.service';
import { RunInterruptedError, WarningSink } from './drug-sync.shared';

const baseLocal = {
  id: 'drug-1',
  code: 'DQG-001',
  sourceHash: 'h1',
  sourceSnapshot: null,
  name: 'Paracetamol 500mg',
  registrationNumber: 'VD-12345-20',
  registeredAt: new Date('2020-01-01T00:00:00.000Z'),
  registrationExpiresAt: new Date('2025-01-01T00:00:00.000Z'),
  strength: '500mg',
  ingredients: 'Paracetamol',
  isPrescription: false,
  specialControlType: 0,
  drugGroup: 'Giảm đau',
  manufacturerName: 'DHG',
  countryOfOrigin: 'Việt Nam',
  route: 'Uống',
};

const baseSource = {
  code: 'DQG-001',
  name: 'Paracetamol 500mg',
  registrationNumber: 'VD-12345-20',
  registeredAt: '2020-01-01',
  registrationExpiresAt: '2025-01-01',
  strength: '500mg',
  ingredients: 'Paracetamol',
  isPrescription: false,
  specialControlType: 0,
  drugGroup: 'Giảm đau',
  manufacturerName: 'DHG',
  countryOfOrigin: 'Việt Nam',
  route: 'Uống',
};

describe('decide()', () => {
  it('chỉ liệt kê cột có S ≠ P trong changed', () => {
    const previous = { ...baseSource };
    const source = { ...baseSource, strength: '650mg', isPrescription: true };
    const decision = decide(baseLocal, previous, source);

    expect(decision.changed).toEqual(['strength', 'isPrescription']);
    expect(decision.final.strength).toBe('650mg');
    expect(decision.final.isPrescription).toBe(true);
    expect(decision.conflicts).toEqual([]);
  });

  it('khi P = null (nâng cấp từ MANUAL): changed gồm mọi cột S khác null', () => {
    const source = {
      ...baseSource,
      registeredAt: null,
      registrationExpiresAt: null,
      drugGroup: null,
      countryOfOrigin: null,
      route: null,
    };
    const decision = decide({ ...baseLocal, name: 'Tên tự nhập' }, null, source);

    expect(decision.changed).toContain('name');
    expect(decision.changed).not.toContain('registeredAt');
    expect(decision.conflicts).toEqual([{ field: 'name', local: 'Tên tự nhập', source: 'Paracetamol 500mg' }]);
  });
});

describe('DrugSyncApplyService.snapshotConflicts()', () => {
  it('idempotent khi gọi 2 lần liên tiếp và ghi đúng 3 số liệu xung đột', async () => {
    const snapshotSet = new Set<string>(['run-1:c-new']);
    const tx = {
      $executeRaw: jest.fn().mockImplementation(() => {
        // Mô phỏng INSERT ... ON CONFLICT DO NOTHING vào tập khoá (runId, conflictId)
        snapshotSet.add('run-1:c-carried');
        snapshotSet.add('run-1:c-auto');
        return Promise.resolve(1);
      }),
      $queryRaw: jest.fn().mockResolvedValue([{ fresh: 1n, carried: 1n, auto: 1n }]),
      drugSyncRun: { update: jest.fn().mockResolvedValue({}) },
    };

    const service = new DrugSyncApplyService({} as never, {} as never, {} as never, {} as never);
    const run = {
      id: 'run-1',
      startedAt: new Date('2026-11-30T08:00:00Z'),
      createdAt: new Date('2026-11-30T08:00:00Z'),
    };

    await service.snapshotConflicts(tx as never, run);
    await service.snapshotConflicts(tx as never, run);

    expect(snapshotSet.size).toBe(3);
    expect(tx.drugSyncRun.update).toHaveBeenCalledTimes(2);
    expect(tx.drugSyncRun.update).toHaveBeenLastCalledWith({
      where: { id: 'run-1' },
      data: { conflictsNew: 1, conflictsCarried: 1, conflictsAutoClosed: 1 },
    });
  });
});

describe('buildChanges()', () => {
  it('ghi giá trị cũ (trong máy) -> mới (nguồn) đầy đủ, kể cả chuỗi dài', () => {
    const longStrength = 'x'.repeat(500);
    const source = { ...baseSource, strength: longStrength };
    const decision = decide(baseLocal, { ...baseSource }, source);
    expect(buildChanges(baseLocal, decision)).toEqual({ strength: { from: '500mg', to: longStrength } });
  });

  it('cột có conflict (máy giữ giá trị nhập tay) đánh dấu conflict: true', () => {
    const local = { ...baseLocal, strength: 'tự nhập' };
    const decision = decide(local, { ...baseSource }, { ...baseSource, strength: '650mg' });
    expect(buildChanges(local, decision)).toEqual({ strength: { from: 'tự nhập', to: '650mg', conflict: true } });
  });

  it('bỏ cột from === to (nguồn đổi nhưng máy đã bằng nguồn)', () => {
    const local = { ...baseLocal, strength: '650mg' };
    const decision = decide(local, { ...baseSource }, { ...baseSource, strength: '650mg' });
    expect(decision.changed).toEqual(['strength']);
    expect(buildChanges(local, decision)).toEqual({});
  });
});

describe('applyUnrecorded(): lô rollback không để lại cảnh báo', () => {
  it('RunInterruptedError (updateMany count 0) → bộ gom cảnh báo và unknownUnits không đổi', async () => {
    const tx = { drugSyncRun: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) } };
    const prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ code: 'A', payload: {}, hash: 'h' }])
        .mockResolvedValue([]),
      $transaction: jest.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    };
    const service = new DrugSyncApplyService(prisma as never, {} as never, {} as never, {} as never);
    jest.spyOn(service, 'applyStagedRows').mockResolvedValue({
      inserted: 1,
      updated: 0,
      unchanged: 0,
      promoted: 0,
      conflicts: 0,
      items: [],
      warnings: ['cảnh báo lô'],
      unknownUnits: ['U1'],
    });
    const sink = new WarningSink();
    const writeInTx = jest.spyOn(sink, 'writeInTx').mockResolvedValue(undefined);
    const unknownUnits = new Set<string>();
    const ctx = { run: { id: 'r1', applyCursor: null }, warnings: sink } as never;
    await expect(service.applyUnrecorded(ctx, new Set(), unknownUnits)).rejects.toBeInstanceOf(RunInterruptedError);
    expect(writeInTx).toHaveBeenCalledWith(tx, 'r1', ['cảnh báo lô']);
    expect(sink.toArray()).toEqual([]);
    expect(unknownUnits.size).toBe(0);
  });

  it('lô commit thì cảnh báo + unknownUnits được nhập đúng một lần (resume không ghi trùng)', async () => {
    const tx = { drugSyncRun: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) } };
    const prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ code: 'A', payload: {}, hash: 'h' }])
        .mockResolvedValue([]),
      $transaction: jest.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    };
    const service = new DrugSyncApplyService(prisma as never, {} as never, {} as never, {} as never);
    jest.spyOn(service, 'applyStagedRows').mockResolvedValue({
      inserted: 1,
      updated: 0,
      unchanged: 0,
      promoted: 0,
      conflicts: 0,
      items: [],
      warnings: ['cảnh báo lô'],
      unknownUnits: ['U1'],
    });
    const sink = new WarningSink();
    jest.spyOn(sink, 'writeInTx').mockResolvedValue(undefined);
    const unknownUnits = new Set<string>();
    const ctx = { run: { id: 'r1', applyCursor: null }, warnings: sink } as never;
    await service.applyUnrecorded(ctx, new Set(), unknownUnits);
    expect(sink.toArray()).toEqual(['cảnh báo lô']);
    expect([...unknownUnits]).toEqual(['U1']);
  });
});
