import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthRole } from 'src/common/types/common.enum';
import { ErrorCode } from 'src/common/types/error-code';
import { BranchProductSearchService } from './branch-product-search.service';
import type { BranchProductSearchScope } from './dtos/branch-product-search.dto';
import type { ProductHitRow } from './repositories/branch-product-search.repository';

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
function makeService(granted: string[] = ['goods-receipt:create']) {
  const repository = {
    search: jest.fn().mockResolvedValue([hit()]),
    findLastPurchase: jest.fn().mockResolvedValue(new Map([['p1', 700]])),
  };
  const permissions = { getGrantedCodes: jest.fn().mockResolvedValue(new Set(granted)) };
  return { service: new BranchProductSearchService(repository as never, permissions as never), repository };
}

const searchQuery = (over: Record<string, unknown> = {}) => ({ scope: 'chain' as BranchProductSearchScope, ...over });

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
