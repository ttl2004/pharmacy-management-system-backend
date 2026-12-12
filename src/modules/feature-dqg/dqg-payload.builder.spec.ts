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
      units: [{ isBaseUnit: true, nationalUnitCode: 'U1', unit: { nationalUnitCode: null } }],
    },
  };
}

function build(
  adjustment: object | null,
  movements: object[] = [],
  batch: (id: string) => ReturnType<typeof batchOf> = batchOf,
) {
  const prisma = {
    stockMovement: { findMany: jest.fn().mockResolvedValue(movements) },
    stockAdjustment: { findUnique: jest.fn().mockResolvedValue(adjustment) },
    stockBatch: {
      findMany: jest
        .fn()
        .mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
          Promise.resolve(where.id.in.map((id: string) => batch(id))),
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

  it('bán xen giữa lập nháp và xác nhận: dòng lệch theo movement, dòng khớp theo tồn lúc xác nhận', async () => {
    const builds = await build(
      take({
        items: [
          // Nháp: tồn 10 đếm 8; bán 3 trước khi xác nhận → tồn lúc xác nhận 7, movement −2 đưa về 5.
          {
            batchId: 'x',
            quantity: -2,
            systemQuantity: 10,
            actualQuantity: 8,
            bookQuantityAtConfirm: 7,
            unitCost: 900,
          },
          // Nháp: tồn 10 đếm 10, bán 3 → tồn lúc xác nhận 7, dòng khớp phải gửi 7/7.
          {
            batchId: 'y',
            quantity: 0,
            systemQuantity: 10,
            actualQuantity: 10,
            bookQuantityAtConfirm: 7,
            unitCost: 800,
          },
        ],
      }),
      [
        {
          createdAt: new Date('2026-11-10T05:00:01Z'),
          batchId: 'x',
          type: 'ADJUST',
          quantity: -2,
          balanceAfter: 5,
          unitCost: 1200,
        },
      ],
    );
    expect(builds[0].payload?.items).toMatchObject([
      { batch_no: 'LO-x', quantity: -2, system_quantity: 7, actual_quantity: 5, price: 1200 },
      { batch_no: 'LO-y', quantity: 0, system_quantity: 7, actual_quantity: 7, price: 800 },
    ]);
  });

  it('kiểm thiếu (thực tế < hệ thống) → quantity âm = thực tế − hệ thống, system/actual giữ nguyên', async () => {
    const builds = await build(
      take({
        items: [{ batchId: 'x', quantity: -4, systemQuantity: 10, actualQuantity: 6, bookQuantityAtConfirm: 10 }],
      }),
      [
        {
          createdAt: new Date('2026-11-10T05:00:01Z'),
          batchId: 'x',
          type: 'ADJUST',
          quantity: -4,
          balanceAfter: 6,
          unitCost: 1,
        },
      ],
    );
    expect(builds[0].payload?.items).toMatchObject([{ quantity: -4, system_quantity: 10, actual_quantity: 6 }]);
  });

  it('kiểm thừa (thực tế > hệ thống) → quantity dương = thực tế − hệ thống', async () => {
    const builds = await build(
      take({
        items: [{ batchId: 'x', quantity: 5, systemQuantity: 10, actualQuantity: 15, bookQuantityAtConfirm: 10 }],
      }),
      [
        {
          createdAt: new Date('2026-11-10T05:00:01Z'),
          batchId: 'x',
          type: 'ADJUST',
          quantity: 5,
          balanceAfter: 15,
          unitCost: 1,
        },
      ],
    );
    expect(builds[0].payload?.items).toMatchObject([{ quantity: 5, system_quantity: 10, actual_quantity: 15 }]);
  });

  it('dòng khớp phiếu cũ (chưa có bookQuantityAtConfirm) → lấy số lập nháp', async () => {
    const builds = await build(
      take({
        items: [{ batchId: 'x', quantity: 0, systemQuantity: 6, actualQuantity: 6, bookQuantityAtConfirm: null }],
      }),
    );
    expect(builds[0].payload?.items).toMatchObject([{ system_quantity: 6, actual_quantity: 6 }]);
  });

  it('dòng có movement đi trước dòng khớp (thứ tự ổn định), dựng 2 lần ra cùng payload', async () => {
    const adjustment = take({
      items: [
        { batchId: 'y', quantity: 0, systemQuantity: 5, actualQuantity: 5, bookQuantityAtConfirm: 5, unitCost: 1000 },
        {
          batchId: 'x',
          quantity: -3,
          systemQuantity: 10,
          actualQuantity: 7,
          bookQuantityAtConfirm: 10,
          unitCost: 1000,
        },
      ],
    });
    const movements = [
      {
        createdAt: new Date('2026-11-10T05:00:01Z'),
        batchId: 'x',
        type: 'ADJUST',
        quantity: -3,
        balanceAfter: 7,
        unitCost: 1200,
      },
    ];
    const first = await build(adjustment, movements);
    const second = await build(adjustment, movements);
    expect(first[0].payload?.items.map((item) => item.batch_no)).toEqual(['LO-x', 'LO-y']);
    expect(second[0].payload).toEqual(first[0].payload);
  });

  it('dòng thiếu số lượng bị bỏ kèm cảnh báo; dòng không phải thuốc bị bỏ; hết dòng → payload null', async () => {
    const builds = await build(
      take({
        items: [
          { batchId: 'x', quantity: 0, systemQuantity: null, actualQuantity: null, bookQuantityAtConfirm: null },
          { batchId: 'y', quantity: 0, systemQuantity: 1, actualQuantity: 1, bookQuantityAtConfirm: 1, unitCost: 1 },
        ],
      }),
      [],
      ((id: string) => ({
        ...batchOf(id),
        product: { ...batchOf(id).product, type: 'OTC_GOODS', drug: null },
      })) as never,
    );
    expect(builds[0].payload).toBeNull();
    expect(builds[0].warnings.length).toBeGreaterThanOrEqual(2);
    expect(builds[0].warnings.join('\n')).not.toContain('Bỏ dòng');
  });

  it('phiếu kiểm bị huỷ → không có phiếu', async () => {
    expect(await build(take({ status: 'CANCELLED' }))).toEqual([]);
  });

  it('chưa xác nhận hoặc xác nhận trước lúc kết nối → không có phiếu', async () => {
    expect(await build(take({ status: 'DRAFT', confirmedAt: null }))).toEqual([]);
    expect(await build(take({ confirmedAt: new Date('2026-10-01T00:00:00Z') }))).toEqual([]);
    // Có movement sau mốc kết nối thì không loại dù confirmedAt cũ hơn (lọc theo movement).
    const moved = await build(
      take({
        confirmedAt: new Date('2026-10-01T00:00:00Z'),
        items: [
          { batchId: 'x', quantity: -1, systemQuantity: 2, actualQuantity: 1, bookQuantityAtConfirm: 2, unitCost: 1 },
        ],
      }),
      [
        {
          createdAt: new Date('2026-11-10T05:00:01Z'),
          batchId: 'x',
          type: 'ADJUST',
          quantity: -1,
          balanceAfter: 1,
          unitCost: 1,
        },
      ],
    );
    expect(moved).toHaveLength(1);
  });
});

describe('DqgPayloadBuilder - ghép mã đơn vị cơ bản', () => {
  const keptItems = async (product: object) => {
    const builds = await build(
      take({ items: [{ batchId: 'x', quantity: 0, systemQuantity: 1, actualQuantity: 1 }] }),
      [],
      (id) => ({ ...batchOf(id), product: { ...batchOf(id).product, ...product } }),
    );
    return builds[0].payload?.items ?? [];
  };

  it('mã chỉ có ở units (product_units không mã) → vẫn gửi với mã đó', async () => {
    const items = await keptItems({
      units: [{ isBaseUnit: true, nationalUnitCode: null, unit: { nationalUnitCode: 'U1' } }],
    });
    expect(items).toMatchObject([{ unit_id: 'U1' }]);
  });

  it('đơn vị cơ bản chưa có mã ở đâu cả → bỏ dòng', async () => {
    const items = await keptItems({
      units: [{ isBaseUnit: true, nationalUnitCode: null, unit: { nationalUnitCode: null } }],
    });
    expect(items).toHaveLength(0);
  });

  it('thuốc không có quy cách đóng gói → bỏ dòng (lý do NO_PACKAGING)', async () => {
    const items = await keptItems({ drug: { code: 'D-x', source: 'DQG', packagings: [] } });
    expect(items).toHaveLength(0);
  });

  it('cảnh báo riêng cho thuốc không có quy cách', async () => {
    const builds = await build(
      take({ items: [{ batchId: 'x', quantity: 0, systemQuantity: 1, actualQuantity: 1 }] }),
      [],
      (id) => ({
        ...batchOf(id),
        product: { ...batchOf(id).product, drug: { code: 'D-x', source: 'DQG', packagings: [] } },
      }),
    );
    expect(builds[0].warnings.join('\n')).toContain('thuốc D-x chưa có quy cách đóng gói trên CSDL Dược nên không gửi');
  });
});
