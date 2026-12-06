import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthRole } from 'src/common/types/common.enum';
import { ErrorCode } from 'src/common/types/error-code';
import { BranchProductSearchService, normalizeCodes, statusOf } from './branch-product-search.service';
import { MAX_RESOLVE_CODES, type BranchProductSearchScope } from './dtos/branch-product-search.dto';
import type { ProductHitRow, ResolveRow } from './repositories/branch-product-search.repository';

const BRANCH_A = '11111111-1111-4111-8111-111111111111';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';

const actor = (role: AuthRole, branchId: string | null = null): RequestActor => ({
  user: { userId: 'u', sid: 's', email: null, role, branchId, roleLevel: 60 },
  ip: null,
  userAgent: null,
  requestId: null,
});
const PM_A = actor(AuthRole.PHARMACY_MANAGER, BRANCH_A);
const ADMIN = actor(AuthRole.ADMIN);

const hit = (over: Partial<ProductHitRow> = {}): ProductHitRow => ({
  id: 'p1',
  code: 'SP0001',
  name: 'Paraichi 500MG',
  barcode: '8936000000011',
  drugId: null,
  registrationNumber: '893100127126',
  image: null,
  type: 'DRUG',
  status: 'ACTIVE',
  unit: { id: 'u1', code: 'VIEN', name: 'Viên' },
  qtyOnHand: 10,
  hasLot: true,
  avgCost: 650,
  ...over,
});
const resolved = (inputCode: string, matchedBy: 'code' | 'barcode', over: Partial<ProductHitRow> = {}): ResolveRow => ({
  ...hit(over),
  inputCode,
  matchedBy,
});

function makeService(granted: string[] = ['goods-receipt:create']) {
  const repository = {
    search: jest.fn().mockResolvedValue([hit()]),
    resolve: jest.fn().mockResolvedValue([]),
    findLastPurchase: jest.fn().mockResolvedValue(new Map([['p1', 700]])),
  };
  const permissions = { getGrantedCodes: jest.fn().mockResolvedValue(new Set(granted)) };
  return { service: new BranchProductSearchService(repository as never, permissions as never), repository };
}

const searchQuery = (over: Record<string, unknown> = {}) => ({ scope: 'chain' as BranchProductSearchScope, ...over });

describe('normalizeCodes', () => {
  it('cắt khoảng trắng, bỏ trống, bỏ trùng không phân biệt hoa thường, giữ thứ tự', () => {
    expect(normalizeCodes([' SP1 ', '', '  ', 'sp1', 'SP2', 'SP1'])).toEqual(['SP1', 'SP2']);
    expect(normalizeCodes(['SP  1', 'sp 1', ' SP\t1 '])).toEqual(['SP 1']);
  });
});

describe('statusOf', () => {
  const row = (over: Partial<ProductHitRow>) => ({ status: 'ACTIVE', hasLot: true, qtyOnHand: 5, ...over });
  it('chain: đang kinh doanh là found dù chưa có lô', () => {
    expect(statusOf(row({ hasLot: false, qtyOnHand: 0 }), 'chain')).toBe('found');
  });
  it('hàng ngừng kinh doanh luôn inactive', () => {
    for (const s of ['chain', 'branch-known', 'branch-in-stock'] as const) {
      expect(statusOf(row({ status: 'INACTIVE' }), s)).toBe('inactive');
    }
  });
  it('branch-known: có lô tồn 0 vẫn found; chưa từng có lô là not_in_branch', () => {
    expect(statusOf(row({ qtyOnHand: 0 }), 'branch-known')).toBe('found');
    expect(statusOf(row({ hasLot: false, qtyOnHand: 0 }), 'branch-known')).toBe('not_in_branch');
  });
  it('branch-in-stock: tồn 0 là out_of_stock; chưa từng có lô là not_in_branch', () => {
    expect(statusOf(row({ qtyOnHand: 0 }), 'branch-in-stock')).toBe('out_of_stock');
    expect(statusOf(row({ hasLot: false, qtyOnHand: 0 }), 'branch-in-stock')).toBe('not_in_branch');
    expect(statusOf(row({}), 'branch-in-stock')).toBe('found');
  });
});

describe('BranchProductSearchService.search', () => {
  it('ký tự đơn "n" được chuyển nguyên cho repository (không chặn độ dài tối thiểu)', async () => {
    const { service, repository } = makeService();
    const res = await service.search(searchQuery({ q: ' n ' }), PM_A);
    expect(repository.search).toHaveBeenCalledWith({ q: 'n', branchId: BRANCH_A, scope: 'chain', limit: 21 });
    expect(res.hits).toHaveLength(1);
  });

  it('mặc định 20 gợi ý; hasMore khi repository trả thừa 1 dòng', async () => {
    const { service, repository } = makeService();
    repository.search.mockResolvedValue(Array.from({ length: 21 }, (_, i) => hit({ id: `p${i}` })));
    const res = await service.search(searchQuery({ scope: 'branch-in-stock' }), PM_A);
    expect(res.hits).toHaveLength(20);
    expect(res.hasMore).toBe(true);
    expect(res.limit).toBe(20);
    expect(res.scope).toBe('branch-in-stock');
  });

  it('PM bị ép về chi nhánh mình; chi nhánh khác → 1506', async () => {
    const { service, repository } = makeService();
    await service.search(searchQuery({ scope: 'branch-known' }), PM_A);
    expect(repository.search).toHaveBeenCalledWith(expect.objectContaining({ branchId: BRANCH_A }));
    await expect(service.search(searchQuery({ branchId: BRANCH_B }), PM_A)).rejects.toMatchObject({
      response: { code: ErrorCode.BRANCH_ACCESS_DENIED },
    });
  });

  it('ADMIN gửi chi nhánh nào xem chi nhánh đó; không gửi = toàn chuỗi (branchId null)', async () => {
    const { service, repository } = makeService();
    await service.search(searchQuery({ branchId: BRANCH_B }), ADMIN);
    expect(repository.search).toHaveBeenLastCalledWith(expect.objectContaining({ branchId: BRANCH_B }));
    const res = await service.search(searchQuery(), ADMIN);
    expect(repository.search).toHaveBeenLastCalledWith(expect.objectContaining({ branchId: null }));
    expect(res.branchId).toBeNull();
  });

  it('có quyền xem giá vốn: trả giá nhập cuối và giá vốn; không có quyền: null và không truy vấn giá', async () => {
    const withCost = makeService(['goods-receipt:create']);
    const a = await withCost.service.search(searchQuery(), PM_A);
    expect(a.hits[0]).toMatchObject({ lastPurchaseCost: 700, avgCost: 650 });

    const noCost = makeService(['stock:read']);
    const b = await noCost.service.search(searchQuery(), PM_A);
    expect(b.hits[0]).toMatchObject({ lastPurchaseCost: null, avgCost: null });
    expect(noCost.repository.findLastPurchase).not.toHaveBeenCalled();
  });
});

describe('BranchProductSearchService.resolve', () => {
  it('found / not_found / not_in_branch / out_of_stock / inactive theo scope branch-in-stock', async () => {
    const { service, repository } = makeService();
    repository.resolve.mockResolvedValue([
      resolved('SP0001', 'code', { id: 'p1' }),
      resolved('SP0002', 'code', { id: 'p2', hasLot: false, qtyOnHand: 0 }),
      resolved('SP0003', 'code', { id: 'p3', qtyOnHand: 0 }),
      resolved('SP0004', 'code', { id: 'p4', status: 'INACTIVE' }),
    ]);
    const res = await service.resolve(
      { scope: 'branch-in-stock', codes: ['SP0001', 'SP0002', 'SP0003', 'SP0004', 'KHONGCO'] },
      PM_A,
    );
    expect(res.items.map((i) => [i.code, i.status, i.matchedBy])).toEqual([
      ['SP0001', 'found', 'code'],
      ['SP0002', 'not_in_branch', 'code'],
      ['SP0003', 'out_of_stock', 'code'],
      ['SP0004', 'inactive', 'code'],
      ['KHONGCO', 'not_found', null],
    ]);
    expect(res.items[1].drug).toMatchObject({ id: 'p2' });
    expect(res.items[4].drug).toBeUndefined();
    expect(res.total).toBe(5);
    expect(res.branchId).toBe(BRANCH_A);
  });

  it('branch-known coi lô tồn 0 là found', async () => {
    const { service, repository } = makeService();
    repository.resolve.mockResolvedValue([resolved('SP0001', 'code', { qtyOnHand: 0 })]);
    const res = await service.resolve({ scope: 'branch-known', codes: ['SP0001'] }, PM_A);
    expect(res.items[0].status).toBe('found');
  });

  it('chain: hàng đang kinh doanh luôn found, kể cả chưa có lô ở chi nhánh', async () => {
    const { service, repository } = makeService();
    repository.resolve.mockResolvedValue([resolved('SP0001', 'code', { hasLot: false, qtyOnHand: 0 })]);
    const res = await service.resolve({ scope: 'chain', codes: ['SP0001'] }, PM_A);
    expect(res.items[0]).toMatchObject({ status: 'found', drug: { hasLot: false } });
  });

  it('khớp mã vạch được báo matchedBy=barcode', async () => {
    const { service, repository } = makeService();
    repository.resolve.mockResolvedValue([resolved('8936000000011', 'barcode')]);
    const res = await service.resolve({ scope: 'chain', codes: ['8936000000011'] }, PM_A);
    expect(res.items[0]).toMatchObject({ status: 'found', matchedBy: 'barcode' });
  });

  it('trim + bỏ trùng trước khi tra; trả đúng thứ tự mã đầu vào', async () => {
    const { service, repository } = makeService();
    const res = await service.resolve({ scope: 'chain', codes: [' SP0009 ', 'sp0009', '', 'SP0010'] }, PM_A);
    expect(repository.resolve).toHaveBeenCalledWith(['SP0009', 'SP0010'], BRANCH_A);
    expect(res.items.map((i) => i.code)).toEqual(['SP0009', 'SP0010']);
  });

  it(`vượt ${MAX_RESOLVE_CODES} mã khác nhau → 1002; đúng ${MAX_RESOLVE_CODES} mã vẫn được`, async () => {
    const { service, repository } = makeService();
    const codes = (n: number) => Array.from({ length: n }, (_, i) => `SP${i}`);
    await expect(service.resolve({ scope: 'chain', codes: codes(MAX_RESOLVE_CODES + 1) }, PM_A)).rejects.toMatchObject({
      errorCode: ErrorCode.HTTP_BAD_REQUEST,
    });
    expect(repository.resolve).not.toHaveBeenCalled();
    await expect(service.resolve({ scope: 'chain', codes: codes(MAX_RESOLVE_CODES) }, PM_A)).resolves.toBeDefined();
    // Trùng nhiều lần nhưng ≤ 2000 mã khác nhau thì không lỗi.
    await expect(
      service.resolve({ scope: 'chain', codes: [...codes(MAX_RESOLVE_CODES), ...codes(100)] }, PM_A),
    ).resolves.toBeDefined();
  });

  it('PM tra chi nhánh khác → 1506', async () => {
    const { service } = makeService();
    await expect(service.resolve({ scope: 'chain', branchId: BRANCH_B, codes: ['SP1'] }, PM_A)).rejects.toMatchObject({
      response: { code: ErrorCode.BRANCH_ACCESS_DENIED },
    });
  });
});
