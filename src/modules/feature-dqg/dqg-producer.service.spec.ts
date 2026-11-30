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

  const sent = (status: string) => ({
    id: 's1',
    status,
    payloadHash: 'hash-cu',
    dirty: false,
    referenceNumber: 'DCK000001',
    refType: 'STOCK_ADJUSTMENT',
    refId: 'a1',
  });
  const newPayload = { transaction_date: '2026-11-10T12:00:00', reference_number: 'DCK000001', items: [] };

  it('phiếu kiểm đã COMPLETED, dựng lại hash khác → giữ nguyên, không reset PENDING, không dirty', async () => {
    const { prisma, service } = make([{ ...slot, payload: newPayload }], sent('COMPLETED'));
    await service.refreshGroup(branch, 'STOCK_ADJUSTMENT', 'a1');
    expect(prisma.dqgSubmission.updateMany).not.toHaveBeenCalled();
    expect(prisma.dqgSubmission.create).not.toHaveBeenCalled();
  });

  it.each(['SENDING', 'ACCEPTED'])('phiếu kiểm đang %s, hash khác → đánh dirty (chờ có kết quả)', async (status) => {
    const { prisma, service } = make([{ ...slot, payload: newPayload }], sent(status));
    await service.refreshGroup(branch, 'STOCK_ADJUSTMENT', 'a1');
    expect(prisma.dqgSubmission.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', status: { in: ['SENDING', 'ACCEPTED'] } },
      data: { dirty: true },
    });
  });

  it.each(['REJECTED', 'ERROR', 'FAILED'])('phiếu kiểm %s, hash khác → dựng lại, reset PENDING', async (status) => {
    const { prisma, service } = make([{ ...slot, payload: newPayload }], sent(status));
    await service.refreshGroup(branch, 'STOCK_ADJUSTMENT', 'a1');
    expect(prisma.dqgSubmission.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', status },
      data: expect.objectContaining({ status: 'PENDING', transactionId: null, attempts: 0 }) as unknown,
    });
  });
});

describe('DqgProducerService.scan() - nguồn quét phiếu kiểm', () => {
  const updatedAt = new Date('2026-11-10T05:00:00Z');

  function makeScan(cursor: { lastCreatedAt: Date | null; lastId: string | null }) {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      $executeRaw: jest.fn().mockResolvedValue(0),
      dqgCursor: {
        upsert: jest.fn().mockResolvedValue(cursor),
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
    return { tx, prisma, builder, service: new DqgProducerService(prisma as never, builder as never) };
  }

  it('phát hiện phiếu kiểm không có movement và dịch con trỏ id=2', async () => {
    const { tx, builder, service } = makeScan({ lastCreatedAt: null, lastId: null });

    const result = await service.scan();

    expect(builder.buildGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'b1' }), 'STOCK_ADJUSTMENT', 'a1');
    expect(result.groups).toBe(1);
    expect(tx.dqgCursor.update).toHaveBeenCalledWith({
      where: { id: 2 },
      data: { lastCreatedAt: updatedAt, lastId: 'a1' },
    });
  });

  it('đã có con trỏ → quét từ (con trỏ − 2 phút), chỉ phiếu đã xác nhận', async () => {
    const stored = new Date('2026-11-10T04:00:00Z');
    const { prisma, service } = makeScan({ lastCreatedAt: stored, lastId: 'z' });

    await service.scan();

    const [args] = prisma.stockAdjustment.findMany.mock.calls[0] as [
      { where: { status: string; updatedAt: { gte: Date } } },
    ];
    expect(args.where.status).toBe('CONFIRMED');
    expect(args.where.updatedAt.gte).toEqual(new Date(stored.getTime() - 2 * 60_000));
  });

  it('rewindCursor lùi con trỏ id=2 (và id=1) về mốc', async () => {
    const mark = new Date('2026-11-09T00:00:00Z');
    const { tx, service } = makeScan({ lastCreatedAt: updatedAt, lastId: 'a1' });

    await service.rewindCursor(mark);

    expect(tx.dqgCursor.update).toHaveBeenCalledWith({ where: { id: 2 }, data: { lastCreatedAt: mark, lastId: null } });
    expect(tx.dqgCursor.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { lastCreatedAt: mark, lastId: null } });
  });
});
