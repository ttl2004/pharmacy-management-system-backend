import type { Prisma } from '@prisma/client';
import { BranchProductSearchRepository } from './branch-product-search.repository';

const B = '11111111-1111-4111-8111-111111111111';

function make() {
  const queryRaw = jest.fn().mockResolvedValue([]);
  return { repo: new BranchProductSearchRepository({ $queryRaw: queryRaw } as never), queryRaw };
}
const sqlOf = (queryRaw: jest.Mock) => (queryRaw.mock.calls as Prisma.Sql[][])[0][0];

describe('BranchProductSearchRepository.search', () => {
  it('ký tự đơn "n": điều kiện chữ có mặt, tham số hoá (không nối chuỗi)', async () => {
    const { repo, queryRaw } = make();
    await repo.search({ q: 'n', branchId: B, scope: 'chain', limit: 21 });
    const sql = sqlOf(queryRaw);
    expect(sql.sql).toContain('"registrationNumber" ILIKE');
    expect(sql.sql).toContain('"barcode" ILIKE');
    expect(sql.values).toContain('%n%');
    expect(sql.values).toContain(B);
    expect(sql.values).toContain(21);
  });

  it('xếp hạng 0 gồm mã vạch của đơn vị bán (product_units), không chỉ mã vạch hàng', async () => {
    const { repo, queryRaw } = make();
    await repo.search({ q: '8936000000011', branchId: B, scope: 'chain', limit: 5 });
    const sql = sqlOf(queryRaw);
    expect(sql.sql).toMatch(/CASE\s+WHEN[\s\S]*"product_units" pu[\s\S]*pu\."barcode" = [\s\S]*THEN 0/);
    expect(sql.values.filter((v) => v === '8936000000011').length).toBeGreaterThanOrEqual(3);
  });

  it('chain không lọc lô; branch-known lọc có lô; branch-in-stock lọc tồn > 0', async () => {
    const chain = make();
    await chain.repo.search({ q: 'a', branchId: B, scope: 'chain', limit: 5 });
    expect(sqlOf(chain.queryRaw).sql).not.toContain('st."lots" > 0');
    expect(sqlOf(chain.queryRaw).sql).not.toContain('st."onHand" > 0');

    const known = make();
    await known.repo.search({ q: 'a', branchId: B, scope: 'branch-known', limit: 5 });
    expect(sqlOf(known.queryRaw).sql).toContain('st."lots" > 0');

    const stock = make();
    await stock.repo.search({ q: 'a', branchId: B, scope: 'branch-in-stock', limit: 5 });
    expect(sqlOf(stock.queryRaw).sql).toContain('st."onHand" > 0');
  });

  it('toàn chuỗi (branchId null) không ràng buộc chi nhánh; q trống không lọc chữ', async () => {
    const { repo, queryRaw } = make();
    await repo.search({ q: '', branchId: null, scope: 'chain', limit: 5 });
    const sql = sqlOf(queryRaw);
    expect(sql.sql).not.toContain('b."branchId" =');
    expect(sql.sql).not.toContain('ILIKE');
  });

  it('escape ký tự đặc biệt của LIKE trong từ khoá', async () => {
    const { repo, queryRaw } = make();
    await repo.search({ q: '50%_', branchId: B, scope: 'chain', limit: 5 });
    expect(sqlOf(queryRaw).values).toContain('%50\\%\\_%');
  });
});

describe('BranchProductSearchRepository.resolve', () => {
  it('không có mã → không truy vấn', async () => {
    const { repo, queryRaw } = make();
    expect(await repo.resolve([], B)).toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('một câu SQL: mã hàng trước, mã vạch chỉ cho mã chưa khớp', async () => {
    const { repo, queryRaw } = make();
    await repo.resolve(['SP1', '893'], B);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const sql = sqlOf(queryRaw).sql;
    expect(sql).toContain('by_code');
    expect(sql).toContain('by_barcode');
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM by_code');
    expect(sql).toContain('"product_units"');
  });
});
