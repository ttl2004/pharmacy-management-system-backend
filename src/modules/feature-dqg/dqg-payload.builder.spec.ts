import { DqgPayloadBuilder } from './dqg-payload.builder';

const branch = { id: 'b1', code: 'CN1', connectedAt: new Date('2026-11-01T00:00:00Z') };
const confirmedAt = new Date('2026-11-10T05:00:00Z');

function batchOf(id: string) {
  return {
    id,
    batchNumber: `LO-${id}`,
    expiryDate: new Date('2027-12-31T00:00:00Z'),
    importPrice: 1000,
    product: {
      code: `SP-${id}`,
      type: 'DRUG',
      trackBatches: true,
      drug: { code: `D-${id}`, source: 'DQG', packagings: [{ nationalUnitCode: 'U1' }] },
      units: [{ nationalUnitCode: 'U1', unit: { nationalUnitCode: null } }],
    },
  };
}

function build(adjustment: object | null, movements: object[] = []) {
  const prisma = {
    stockMovement: { findMany: jest.fn().mockResolvedValue(movements) },
    stockAdjustment: { findUnique: jest.fn().mockResolvedValue(adjustment) },
    stockBatch: {
      findMany: jest
        .fn()
        .mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
          Promise.resolve(where.id.in.map((id: string) => batchOf(id))),
        ),
    },
  };
  return new DqgPayloadBuilder(prisma as never).buildGroup(branch, 'STOCK_ADJUSTMENT', 'a1');
}

const take = (over: object = {}) => ({
  code: 'DCK000001',
  type: 'STOCK_TAKE',
  status: 'CONFIRMED',
  branchId: 'b1',
  reason: 'Kiểm định kỳ',
  confirmedAt,
  items: [],
  ...over,
});

describe('DqgPayloadBuilder.buildGroup() - phiếu kiểm kho', () => {
  it('mọi dòng khớp (không movement) → 1 phiếu STOCK_TAKING đủ dòng quantity 0', async () => {
    const builds = await build(
      take({
        items: [
          { batchId: 'x', quantity: 0, systemQuantity: 98, actualQuantity: 98 },
          { batchId: 'y', quantity: 0, systemQuantity: 100, actualQuantity: 100 },
        ],
      }),
    );
    expect(builds).toHaveLength(1);
    expect(builds[0]).toMatchObject({ slot: 'TAKE', kind: 'STOCK_TAKING', referenceNumber: 'DCK000001' });
    expect(builds[0].payload?.items).toMatchObject([
      { batch_no: 'LO-x', quantity: 0, system_quantity: 98, actual_quantity: 98, price: 1000 },
      { batch_no: 'LO-y', quantity: 0, system_quantity: 100, actual_quantity: 100 },
    ]);
    expect(builds[0].payload?.transaction_date).toBe('2026-11-10T12:00:00');
  });

  it('lẫn dòng lệch và dòng khớp → đủ dòng, giá theo movement nếu có', async () => {
    const builds = await build(
      take({
        items: [
          { batchId: 'x', quantity: -3, systemQuantity: 10, actualQuantity: 7 },
          { batchId: 'y', quantity: 0, systemQuantity: 5, actualQuantity: 5 },
        ],
      }),
      [
        {
          createdAt: new Date('2026-11-10T05:00:01Z'),
          batchId: 'x',
          type: 'ADJUST',
          quantity: -3,
          balanceAfter: 7,
          unitCost: 1200,
        },
      ],
    );
    expect(builds).toHaveLength(1);
    expect(builds[0].payload?.items).toMatchObject([
      { batch_no: 'LO-x', quantity: -3, system_quantity: 10, actual_quantity: 7, price: 1200 },
      { batch_no: 'LO-y', quantity: 0, system_quantity: 5, actual_quantity: 5, price: 1000 },
    ]);
  });

  it('phiếu kiểm bị huỷ → payload null (không gửi)', async () => {
    const builds = await build(
      take({ status: 'CANCELLED', items: [{ batchId: 'x', quantity: 0, systemQuantity: 1, actualQuantity: 1 }] }),
    );
    expect(builds).toHaveLength(1);
    expect(builds[0].payload).toBeNull();
  });

  it('chưa xác nhận hoặc xác nhận trước lúc kết nối → không có phiếu', async () => {
    expect(await build(take({ status: 'DRAFT', confirmedAt: null }))).toEqual([]);
    expect(await build(take({ confirmedAt: new Date('2026-10-01T00:00:00Z') }))).toEqual([]);
  });
});
