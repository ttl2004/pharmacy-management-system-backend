import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthRole } from 'src/common/types/common.enum';
import { ErrorCode } from 'src/common/types/error-code';
import type { JwtUser } from '../../feature-auth/authz/types/authz.types';
import { PriceBookRowsService } from './price-book-rows.service';

const userOf = (role: AuthRole, branchId: string | null): JwtUser =>
  ({ userId: `${role}-1`, sid: 's', email: null, role, branchId, roleLevel: 80 }) as JwtUser;
const actorOf = (user: JwtUser): RequestActor => ({ user, ip: '10.0.0.1', userAgent: null, requestId: 'req-1' });

const ADMIN = userOf(AuthRole.ADMIN, null);
const SUPER_ADMIN = userOf(AuthRole.SUPER_ADMIN, null);
const MANAGER = userOf(AuthRole.PHARMACY_MANAGER, 'branch-1');
const SALES = userOf(AuthRole.SALES_STAFF, 'branch-1');

const TX = { marker: 'tx' };

const row = (over: Record<string, unknown> = {}) => ({
  productUnitId: 'pu-1',
  productId: 'prod-1',
  unitId: 'unit-1',
  code: 'SP0001',
  name: 'Paracetamol',
  unitName: 'Viên',
  factor: 1,
  generalPrice: 500,
  ...over,
});

function makeService(unit: Record<string, unknown> | null = null, rows: ReturnType<typeof row>[] = []) {
  const rowsRepository = {
    findPage: jest.fn().mockResolvedValue({ items: rows, total: rows.length }),
    findAll: jest.fn().mockResolvedValue(rows),
    findProductUnit: jest.fn().mockResolvedValue(unit),
    setGeneralPrice: jest.fn().mockResolvedValue(undefined),
    transaction: jest.fn().mockImplementation((work: (tx: unknown) => unknown) => work(TX)),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new PriceBookRowsService(rowsRepository as never, audit as never);
  return { service, rowsRepository, audit };
}

describe('PriceBookRowsService — chỉ vai trò toàn chuỗi', () => {
  it.each([
    ['ADMIN', ADMIN],
    ['SUPER_ADMIN', SUPER_ADMIN],
  ])('%s đọc được rows và grouped-rows', async (_n, user) => {
    const { service } = makeService(null, [row()]);
    await expect(service.listRows({}, user)).resolves.toMatchObject({ total: 1 });
    await expect(service.listGroupedRows({}, user)).resolves.toMatchObject({ total: 1 });
  });

  it.each([
    ['PHARMACY_MANAGER', MANAGER],
    ['SALES_STAFF', SALES],
  ])('%s bị 403 ở rows, grouped-rows, general-price', async (_n, user) => {
    const { service, rowsRepository } = makeService({ id: 'pu-1', salePrice: 500, product: { code: 'A', name: 'B' } });
    const denied = { response: { code: ErrorCode.PERMISSION_DENIED }, status: 403 };
    await expect(service.listRows({}, user)).rejects.toMatchObject(denied);
    await expect(service.listGroupedRows({}, user)).rejects.toMatchObject(denied);
    await expect(
      service.setGeneralPrice({ drugId: 'prod-1', unitId: 'unit-1', price: 650 }, actorOf(user)),
    ).rejects.toMatchObject(denied);
    expect(rowsRepository.findPage).not.toHaveBeenCalled();
    expect(rowsRepository.setGeneralPrice).not.toHaveBeenCalled();
  });
});

describe('PriceBookRowsService — dòng giá chỉ còn giá chung', () => {
  it('rows chỉ trả drugId, unitId, code, name, unitName, factor, generalPrice', async () => {
    // Repository có thể (nhầm) trả thêm cột — response vẫn phải gọn.
    const { service, rowsRepository } = makeService(null, [row({ onHand: 9, avgCost: 1, lastPurchaseCost: 2 })]);
    const res = await service.listRows({ page: 2, pageSize: 10 }, ADMIN);
    expect(rowsRepository.findPage).toHaveBeenCalledWith(
      { codes: [], code: undefined, name: undefined, categoryIds: [] },
      2,
      10,
    );
    expect(res).toEqual({
      items: [
        {
          drugId: 'prod-1',
          unitId: 'unit-1',
          code: 'SP0001',
          name: 'Paracetamol',
          unitName: 'Viên',
          factor: 1,
          generalPrice: 500,
        },
      ],
      total: 1,
      page: 2,
      pageSize: 10,
    });
  });

  it('grouped-rows gom theo thuốc, sắp theo hệ số, không có tồn', async () => {
    const rows = [
      row({ productUnitId: 'pu-2', unitId: 'unit-2', unitName: 'Hộp', factor: 10, generalPrice: 5000 }),
      row(),
    ];
    const { service } = makeService(null, rows);
    const res = await service.listGroupedRows({}, ADMIN);
    expect(res.total).toBe(1);
    expect(res.items[0]).toEqual({
      drugId: 'prod-1',
      code: 'SP0001',
      name: 'Paracetamol',
      units: [
        expect.objectContaining({ unitName: 'Viên', factor: 1 }),
        expect.objectContaining({ unitName: 'Hộp', factor: 10 }),
      ],
    });
    expect(Object.keys(res.items[0].units[0]).sort()).toEqual(
      ['code', 'drugId', 'factor', 'generalPrice', 'name', 'unitId', 'unitName'].sort(),
    );
  });

  it('grouped-rows chỉ đọc danh mục một lần, giữ nguyên kết quả gom và phân trang', async () => {
    const rows = [
      row({ productId: 'prod-2', code: 'SP0002', name: 'B', productUnitId: 'pu-3' }),
      row({ productUnitId: 'pu-2', unitId: 'unit-2', unitName: 'Hộp', factor: 10 }),
      row(),
    ];
    const { service, rowsRepository } = makeService(null, rows);
    const res = await service.listGroupedRows({ name: 'a', page: 2, pageSize: 1 }, ADMIN);
    expect(rowsRepository.findAll).toHaveBeenCalledTimes(1);
    expect(res.total).toBe(2);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({ drugId: 'prod-2', code: 'SP0002' });
    const first = await service.listGroupedRows({ name: 'a' }, ADMIN);
    expect(first.items[0].units.map((u) => u.unitName)).toEqual(['Viên', 'Hộp']);
  });
});

describe('PriceBookRowsService — sửa giá chung', () => {
  const unit = { id: 'pu-1', salePrice: 500, product: { code: 'SP0001', name: 'Paracetamol' } };

  it('ghi PRODUCT.PRICE_CHANGED, amount = giá mới (bigint), nhãn = mã sản phẩm, branchIds []', async () => {
    const { service, rowsRepository, audit } = makeService(unit);

    await service.setGeneralPrice({ drugId: 'prod-1', unitId: 'unit-1', price: 650 }, actorOf(ADMIN));

    expect(rowsRepository.setGeneralPrice).toHaveBeenCalledWith(TX, 'pu-1', 650, ADMIN.userId);
    expect(audit.record).toHaveBeenCalledTimes(1);
    const [tx, actor, entries] = audit.record.mock.calls[0] as [unknown, Record<string, unknown>, unknown[]];
    expect(tx).toBe(TX);
    expect(actor).toMatchObject({ userId: ADMIN.userId, ip: '10.0.0.1', requestId: 'req-1' });
    expect(entries).toEqual([
      {
        event: 'PRODUCT.PRICE_CHANGED',
        entityType: 'products',
        entityId: 'prod-1',
        entityLabel: 'SP0001',
        branchIds: [],
        before: { unitId: 'unit-1', salePrice: 500 },
        after: { unitId: 'unit-1', salePrice: 650 },
        amount: 650n,
        searchTerms: ['SP0001', 'Paracetamol'],
      },
    ]);
  });

  it('giá không đổi thì không ghi', async () => {
    const { service, rowsRepository, audit } = makeService(unit);
    await service.setGeneralPrice({ drugId: 'prod-1', unitId: 'unit-1', price: 500 }, actorOf(ADMIN));
    expect(rowsRepository.setGeneralPrice).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('đơn vị không thuộc hàng → INVALID_REFERENCE', async () => {
    const { service } = makeService(null);
    await expect(
      service.setGeneralPrice({ drugId: 'prod-1', unitId: 'x', price: 600 }, actorOf(SUPER_ADMIN)),
    ).rejects.toMatchObject({ errorCode: ErrorCode.INVALID_REFERENCE });
  });
});
