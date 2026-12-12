import { Prisma } from '@prisma/client';
import { DrugRepository } from './drug.repository';

/** Câu SQL đã gộp của một lần gọi `$queryRaw` dạng tagged template. */
const sqlOf = (call: unknown[]) => {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  return Prisma.sql(strings, ...values);
};

describe('DrugRepository — cờ kê đơn hàng hoá', () => {
  it('một câu UPDATE … RETURNING, trả id/mã/cờ trước-sau của từng hàng bị đổi', async () => {
    const rows = [{ id: 'p1', code: 'SP1', before: false, after: true }];
    const queryRaw = jest.fn().mockResolvedValue(rows);
    const tx = { $queryRaw: queryRaw, $executeRaw: jest.fn() };
    const repository = new DrugRepository({} as never);

    const changed = await repository.syncProductPrescription(tx as never, new Date(), 'actor-id');

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    const sql = (queryRaw.mock.calls[0] as [TemplateStringsArray])[0].join('?');
    expect(sql).toMatch(/UPDATE "products"/);
    expect(sql).toMatch(/RETURNING/);
    expect(changed).toEqual(rows);
  });
});

describe('DrugRepository — danh sách theo cấp độ HDSD', () => {
  function makeRepo(rows: unknown[] = []) {
    const queryRaw = jest.fn().mockResolvedValue(rows);
    return { queryRaw, repository: new DrugRepository({ $queryRaw: queryRaw } as never) };
  }

  it('lấy trang theo cột leafletLevel (không EXISTS), sắp cấp độ rồi sort, đếm riêng; bộ lọc/tìm kiếm ILIKE giữ nguyên', async () => {
    const queryRaw = jest
      .fn()
      .mockResolvedValueOnce([{ id: 'x' }])
      .mockResolvedValueOnce([{ total: BigInt(7) }]);
    const repository = new DrugRepository({ $queryRaw: queryRaw } as never);

    const result = await repository.findLeafletPageIds({
      filter: { isPrescription: true },
      search: '50%',
      searchFields: ['code', 'name', 'ingredients', 'registrationNumber'],
      sort: 'name:asc',
      page: 2,
      limit: 20,
      priority: true,
      levels: ['EXTRACTED', 'NONE'],
    });

    expect(result).toEqual({ ids: ['x'], total: 7 });
    const rowsSql = sqlOf(queryRaw.mock.calls[0]).sql;
    expect(rowsSql).not.toMatch(/EXISTS|drug_leaflet_versions|CASE/);
    expect(rowsSql).toMatch(/d\."leafletLevel" IN \(\?,\?\)/);
    expect(rowsSql).toMatch(/ILIKE/);
    expect(rowsSql).toMatch(/ORDER BY d\."leafletLevel",d\."name" ASC,d\."id" ASC/);
    expect(rowsSql).toMatch(/LIMIT \? OFFSET \?/);
    expect(sqlOf(queryRaw.mock.calls[0]).values).toEqual(expect.arrayContaining(['%50\\%%', 0, 2, 20, 20]));
    expect(sqlOf(queryRaw.mock.calls[1]).sql).not.toMatch(/ORDER BY|LIMIT/);
  });

  it('không priority thì không sắp theo cấp độ', async () => {
    const queryRaw = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ total: BigInt(0) }]);
    const repository = new DrugRepository({ $queryRaw: queryRaw } as never);

    await repository.findLeafletPageIds({
      filter: {},
      searchFields: [],
      sort: 'name:desc',
      page: 1,
      limit: 10,
      priority: false,
      levels: ['ATTACHED'],
    });

    const rowsSql = sqlOf(queryRaw.mock.calls[0]).sql;
    expect(rowsSql).toMatch(/ORDER BY d\."name" DESC,d\."id" ASC/);
    expect(rowsSql).toMatch(/d\."leafletLevel" IN \(\?\)/);
    expect(sqlOf(queryRaw.mock.calls[0]).values).toContain(1);
  });

  it('chọn version CAO NHẤT có finalFields bằng DISTINCT ON, chỉ cho drugId truyền vào', async () => {
    const { queryRaw, repository } = makeRepo([]);

    await repository.findLatestExtracted(['a', 'b']);

    const latestSql = sqlOf(queryRaw.mock.calls[0]).sql;
    expect(latestSql).toMatch(/DISTINCT ON \(v\."drugId"\)/);
    expect(latestSql).toMatch(/ORDER BY v\."drugId", v\."version" DESC NULLS LAST/);
    expect(latestSql).toMatch(/"finalFields" IS NOT NULL AND jsonb_typeof/);
    expect(latestSql).toMatch(/ANY\(\?::uuid\[\]\)/);
    expect(sqlOf(queryRaw.mock.calls[0]).values[0]).toEqual(['a', 'b']);
  });

  it('không có drugId thì không truy vấn', async () => {
    const { queryRaw, repository } = makeRepo();

    expect(await repository.findLatestExtracted([])).toEqual([]);
    expect(await repository.findPackagings([])).toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
