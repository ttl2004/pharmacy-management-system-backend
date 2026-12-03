import { PrismaClient } from '@prisma/client';
import type { PrismaService } from 'src/common/databases/prisma.service';
import { createTestPrisma, resetSchema } from 'src/test-support/db-test';
import { CatalogTransactions } from '../catalog-transactions';
import { ProductRepository } from '../product/repositories/product.repository';
import { DqgMappingService } from './dqg-mapping.service';

/** Lưu ghép mã: chỉ kiểm/ghi mã người dùng thật sự đổi; mã kế thừa gửi lại không bị chép cứng. */
describe('DqgMappingService.save — mã kế thừa (db)', () => {
  let prisma: PrismaClient;
  let service: DqgMappingService;
  const actor = { user: { userId: '00000000-0000-4000-8000-000000000001' }, requestId: null, ip: null } as never;
  let productId: string;
  let baseUnitId: string;
  let subUnitId: string;
  let drugCode: string;

  beforeAll(async () => {
    prisma = await createTestPrisma();
    const client = prisma as unknown as PrismaService;
    service = new DqgMappingService(
      client,
      new CatalogTransactions(client),
      new ProductRepository(client),
      { record: () => Promise.resolve() } as never,
      {} as never,
    );
  });
  afterAll(async () => prisma.$disconnect());

  beforeEach(async () => {
    await resetSchema(prisma);
    await prisma.nationalUnit.createMany({
      data: [
        { code: 'U1', name: 'U1' },
        { code: 'U2', name: 'U2' },
        { code: 'OLD', name: 'Cũ', isActive: false },
        { code: 'OFF', name: 'Tắt', isActive: false },
      ],
    });
    // Đơn vị phụ kế thừa mã OLD (đã inactive); đơn vị cơ bản chưa có mã.
    const base = await prisma.unit.create({ data: { code: 'BASE', name: 'Viên' } });
    const sub = await prisma.unit.create({ data: { code: 'SUB', name: 'Hộp', nationalUnitCode: 'OLD' } });
    baseUnitId = base.id;
    subUnitId = sub.id;
    const category = await prisma.category.create({ data: { name: 'Thuốc' } });
    drugCode = 'D-1';
    await prisma.drug.create({
      data: {
        code: drugCode,
        name: 'T',
        source: 'DQG',
        packagings: { create: [{ nationalUnitCode: 'U1', position: 0 }] },
      },
    });
    const manual = await prisma.drug.create({ data: { code: 'M-1', name: 'Tay', source: 'MANUAL' } });
    const product = await prisma.product.create({
      data: { code: 'P1', name: 'P1', type: 'DRUG', categoryId: category.id, baseUnitId: base.id, drugId: manual.id },
    });
    productId = product.id;
    await prisma.productUnit.create({
      data: { productId, unitId: base.id, conversionRate: 1, salePrice: 1000, isBaseUnit: true },
    });
    await prisma.productUnit.create({
      data: { productId, unitId: sub.id, conversionRate: 10, salePrice: 10000, isBaseUnit: false },
    });
  });

  const codes = async () =>
    Object.fromEntries(
      (await prisma.productUnit.findMany({ where: { productId } })).map((row) => [row.unitId, row.nationalUnitCode]),
    );

  it('mã kế thừa inactive + chỉ sửa đơn vị cơ bản → lưu được, đơn vị phụ vẫn null', async () => {
    const row = await service.save(
      {
        drugId: productId,
        nationalDrugId: drugCode,
        units: [
          { unitId: baseUnitId, nationalUnitId: 'U1' },
          { unitId: subUnitId, nationalUnitId: 'OLD' },
        ],
      },
      actor,
    );
    expect(await codes()).toEqual({ [baseUnitId]: 'U1', [subUnitId]: null });
    const sub = row.units.find((u) => u.unitId === subUnitId)!;
    expect(sub).toMatchObject({ nationalUnitId: 'OLD', inherited: true });
    expect(row.units.find((u) => u.unitId === baseUnitId)).toMatchObject({ nationalUnitId: 'U1', inherited: false });
  });

  it('người dùng tự chọn mã inactive → vẫn bị chặn', async () => {
    await expect(
      service.save(
        {
          drugId: productId,
          nationalDrugId: drugCode,
          units: [
            { unitId: baseUnitId, nationalUnitId: 'U1' },
            { unitId: subUnitId, nationalUnitId: 'OFF' },
          ],
        },
        actor,
      ),
    ).rejects.toThrow(/OFF/);
    expect(await codes()).toEqual({ [baseUnitId]: null, [subUnitId]: null });
  });

  it('gửi lại đúng mã kế thừa → không chép cứng; đơn vị cơ bản vẫn phải có mã hợp lệ (R08)', async () => {
    await prisma.unit.update({ where: { id: baseUnitId }, data: { nationalUnitCode: 'U1' } });
    await service.save(
      { drugId: productId, nationalDrugId: drugCode, units: [{ unitId: baseUnitId, nationalUnitId: 'U1' }] },
      actor,
    );
    expect(await codes()).toEqual({ [baseUnitId]: null, [subUnitId]: null });

    await expect(
      service.save(
        { drugId: productId, nationalDrugId: drugCode, units: [{ unitId: baseUnitId, nationalUnitId: 'U2' }] },
        actor,
      ),
    ).rejects.toThrow(/không thuộc quy cách đóng gói/);
  });
  it('thuốc DQG chưa có quy cách + đơn vị cơ bản chưa mã → lưu được (không chặn R08)', async () => {
    await prisma.drug.create({ data: { code: 'D-NOPACK', name: 'Không quy cách', source: 'DQG' } });
    await service.save(
      { drugId: productId, nationalDrugId: 'D-NOPACK', units: [{ unitId: subUnitId, nationalUnitId: 'U2' }] },
      actor,
    );
    expect(await codes()).toEqual({ [baseUnitId]: null, [subUnitId]: 'U2' });
  });

  it('thuốc có quy cách + đơn vị cơ bản chưa mã → vẫn bị chặn 1641', async () => {
    await expect(
      service.save(
        { drugId: productId, nationalDrugId: drugCode, units: [{ unitId: subUnitId, nationalUnitId: 'U2' }] },
        actor,
      ),
    ).rejects.toThrow(/chưa có mã đơn vị CSDL Dược/);
  });
});
