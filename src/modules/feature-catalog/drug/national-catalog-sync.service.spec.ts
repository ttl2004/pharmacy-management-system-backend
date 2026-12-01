import { NationalCatalogSyncService, NationalSyncOutcome } from './national-catalog-sync.service';

jest.mock('src/common/databases/advisory-lock', () => ({ lockAdvisoryKeys: jest.fn().mockResolvedValue(undefined) }));

interface InternalUnit {
  id: string;
  code: string;
  name: string;
  nationalUnitCode: string | null;
  isDeleted: boolean;
}

/** DB giả: `national_units` đang hoạt động + `units` nội bộ; `$transaction` hoàn tác `units` nếu callback ném lỗi. */
function build(opts: {
  national: { code: string; name: string }[];
  internal?: InternalUnit[];
  catalogFails?: boolean;
}) {
  let units: InternalUnit[] = (opts.internal ?? []).map((u) => ({ ...u }));
  let seq = 0;
  const makeTx = () => ({
    nationalUnit: {
      findMany: jest.fn((arg?: { where?: unknown }) =>
        Promise.resolve(arg?.where ? opts.national : opts.national.map((u) => ({ ...u, isActive: true }))),
      ),
    },
    unit: {
      findMany: jest.fn(() => Promise.resolve(units.map((u) => ({ ...u })))),
      updateMany: jest.fn(
        ({ where, data }: { where: { id: { in: string[] } }; data: { nationalUnitCode: string } }) => {
          for (const u of units) if (where.id.in.includes(u.id)) u.nationalUnitCode = data.nationalUnitCode;
          return Promise.resolve({ count: where.id.in.length });
        },
      ),
      create: jest.fn(({ data }: { data: { code: string; name: string; nationalUnitCode: string } }) => {
        units.push({ id: `new${++seq}`, isDeleted: false, ...data });
        return Promise.resolve({});
      }),
    },
    $executeRaw: jest.fn().mockResolvedValue(0),
  });
  const prisma = {
    $transaction: async (fn: (tx: ReturnType<typeof makeTx>) => Promise<unknown>) => {
      const snapshot = units.map((u) => ({ ...u }));
      try {
        return await fn(makeTx());
      } catch (e) {
        units = snapshot;
        throw e;
      }
    },
  };
  const rows = opts.national.map((u) => ({ id: u.code, name: u.name }));
  const catalog = {
    fetchCatalog: jest.fn((_acc: string, api: string) =>
      api !== 'units' && opts.catalogFails
        ? Promise.reject(new Error('nguồn lỗi'))
        : Promise.resolve(api === 'units' ? rows : [{ id: 'x', name: 'X' }]),
    ),
  };
  const accounts = { getChainAccount: jest.fn().mockResolvedValue({ id: 'acc' }) };
  const service = new NationalCatalogSyncService(prisma as never, accounts as never, catalog as never);
  return { service, getUnits: () => units };
}

const unit = (id: string, name: string, nationalUnitCode: string | null = null): InternalUnit => ({
  id,
  code: id.toUpperCase(),
  name,
  nationalUnitCode,
  isDeleted: false,
});

describe('NationalCatalogSyncService.syncAll()', () => {
  it('ghép theo tên bỏ dấu, tạo mới khi không trùng; gán LINKED/CREATED đúng mã', async () => {
    const { service, getUnits } = build({
      national: [
        { code: 'A', name: 'Hộp' },
        { code: 'B', name: 'Viên' },
        { code: 'C', name: 'Chai' },
      ],
      internal: [unit('u1', 'hop'), unit('u2', 'Chai', 'C')],
    });
    const outcome = await service.syncAll();
    expect(outcome.seeded.linkedCodes).toEqual(['A']);
    expect(outcome.seeded.createdCodes).toEqual(['B']);
    expect(outcome.seeded).toMatchObject({ linked: 1, created: 1 });
    const mapping = Object.fromEntries(outcome.unitItems.map((i) => [i.code, i.unitMapping]));
    expect(mapping).toEqual({ A: 'LINKED', B: 'CREATED', C: undefined });
    expect(getUnits().find((u) => u.id === 'u1')?.nationalUnitCode).toBe('A');
  });

  it('hai mã quốc gia trùng tên sau bỏ dấu: mã sau không ghi đè, được tạo đơn vị riêng', async () => {
    const { service, getUnits } = build({
      national: [
        { code: 'A', name: 'Hộp' },
        { code: 'B', name: 'Hop' },
      ],
      internal: [unit('u1', 'Hộp')],
    });
    const outcome = await service.syncAll();
    expect(getUnits().find((u) => u.id === 'u1')?.nationalUnitCode).toBe('A');
    expect(outcome.seeded.linkedCodes).toEqual(['A']);
    expect(outcome.seeded.createdCodes).toEqual(['B']);
    expect(getUnits().filter((u) => u.nationalUnitCode === 'B')).toHaveLength(1);
  });

  it('record chạy sau khi seed, nhận unitMapping đã gán, cùng transaction', async () => {
    const { service } = build({ national: [{ code: 'A', name: 'Hộp' }] });
    let seen: NationalSyncOutcome | undefined;
    await service.syncAll((_tx, o) => {
      seen = o;
      return Promise.resolve();
    });
    expect(seen?.unitItems[0].unitMapping).toBe('CREATED');
    expect(seen?.seeded.created).toBe(1);
  });

  it('record ném lỗi/huỷ: hoàn tác đơn vị đã tạo/ghép', async () => {
    const { service, getUnits } = build({
      national: [
        { code: 'A', name: 'Hộp' },
        { code: 'B', name: 'Viên' },
      ],
      internal: [unit('u1', 'Hộp')],
    });
    await expect(service.syncAll(() => Promise.reject(new Error('huỷ')))).rejects.toThrow('huỷ');
    expect(getUnits()).toEqual([unit('u1', 'Hộp')]);
  });

  it('tải danh mục phụ lỗi: chưa tạo/ghép đơn vị nào', async () => {
    const { service, getUnits } = build({
      national: [{ code: 'A', name: 'Hộp' }],
      internal: [unit('u1', 'Hộp')],
      catalogFails: true,
    });
    const record = jest.fn();
    await expect(service.syncAll(record)).rejects.toThrow('nguồn lỗi');
    expect(record).not.toHaveBeenCalled();
    expect(getUnits()).toEqual([unit('u1', 'Hộp')]);
  });
});
