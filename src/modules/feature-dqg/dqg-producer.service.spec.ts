import { DqgProducerService } from './dqg-producer.service';

const branch = { id: 'b1', code: 'CN1', connectedAt: new Date('2026-11-01T00:00:00Z') };
const slot = { slot: 'TAKE', kind: 'STOCK_TAKING', reason: null, referenceNumber: 'DCK000001', warnings: [] };

function make(builds: object[], existing: object | null = null) {
  const prisma = {
    dqgSubmission: {
      findUnique: jest.fn().mockResolvedValue(existing),
      create: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const builder = { buildGroup: jest.fn().mockResolvedValue(builds) };
  return { prisma, service: new DqgProducerService(prisma as never, builder as never) };
}

describe('DqgProducerService.refreshGroup() - phiếu kiểm kho', () => {
  it('phiếu kiểm có dòng → tạo phiếu PENDING', async () => {
    const payload = { transaction_date: '2026-11-10T12:00:00', reference_number: 'DCK000001', items: [] };
    const { prisma, service } = make([{ ...slot, payload }]);
    await service.refreshGroup(branch, 'STOCK_ADJUSTMENT', 'a1');
    expect(prisma.dqgSubmission.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: 'STOCK_TAKING',
        status: 'PENDING',
        referenceNumber: 'DCK000001',
        refType: 'STOCK_ADJUSTMENT',
        refId: 'a1',
      }) as unknown,
    });
  });

  it('phiếu kiểm bị huỷ trước khi gửi (PENDING) → thành SKIPPED, không gửi nữa', async () => {
    const { prisma, service } = make([{ ...slot, payload: null }], {
      id: 's1',
      status: 'PENDING',
      referenceNumber: 'DCK000001',
      refType: 'STOCK_ADJUSTMENT',
      refId: 'a1',
    });
    await service.refreshGroup(branch, 'STOCK_ADJUSTMENT', 'a1');
    expect(prisma.dqgSubmission.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', status: { in: ['PENDING', 'SKIPPED'] } },
      data: expect.objectContaining({ status: 'SKIPPED', payloadHash: null }) as unknown,
    });
  });
});

describe('DqgProducerService.scan() - nguồn quét phiếu kiểm', () => {
  it('phát hiện phiếu kiểm không có movement và dịch con trỏ id=2', async () => {
    const updatedAt = new Date('2026-11-10T05:00:00Z');
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      dqgCursor: {
        upsert: jest.fn().mockResolvedValue({ lastCreatedAt: null, lastId: null }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
      branchDqgConnection: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ branchId: 'b1', connectedAt: branch.connectedAt, branch: { code: 'CN1' } }]),
      },
      stockMovement: { findMany: jest.fn().mockResolvedValue([]) },
      stockAdjustment: {
        findMany: jest.fn().mockResolvedValue([{ id: 'a1', updatedAt, branchId: 'b1', confirmedAt: updatedAt }]),
      },
    };
    const builder = { buildGroup: jest.fn().mockResolvedValue([]) };
    const service = new DqgProducerService(prisma as never, builder as never);

    const result = await service.scan();

    expect(builder.buildGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'b1' }), 'STOCK_ADJUSTMENT', 'a1');
    expect(result.groups).toBe(1);
    expect(tx.dqgCursor.update).toHaveBeenCalledWith({
      where: { id: 2 },
      data: { lastCreatedAt: updatedAt, lastId: 'a1' },
    });
  });
});
