import { DrugSyncApplyService, decide } from './drug-sync-apply.service';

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
