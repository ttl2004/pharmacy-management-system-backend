import { PrismaClient } from '@prisma/client';
import type { PrismaService } from 'src/common/databases/prisma.service';
import { DqgConnectionService } from 'src/modules/feature-dqg/dqg-connection.service';
import { DqgPayloadBuilder } from 'src/modules/feature-dqg/dqg-payload.builder';
import { createTestPrisma, resetSchema } from 'src/test-support/db-test';
import { DqgMappingService } from './dqg-mapping.service';

/**
 * Ba nơi dùng chung một định nghĩa "chưa ghép mã đầy đủ" (số đếm SQL, `isFullyMapped` ở danh sách, builder bỏ dòng)
 * phải ra cùng kết quả trên ma trận ca, trên PostgreSQL thật.
 */
describe('Định nghĩa thuốc chưa ghép mã thống nhất (db)', () => {
  let prisma: PrismaClient;
  const expectedMapped = new Set(['OK', 'FALLBACK']);

  beforeAll(async () => {
    prisma = await createTestPrisma();
    await resetSchema(prisma);
  });
  afterAll(async () => prisma.$disconnect());

  it('count == số dòng cần ghép (!isFullyMapped, trừ NO_PACKAGING) ; NO_PACKAGING không đếm nhưng builder vẫn bỏ', async () => {
    for (const code of ['U1', 'U2']) await prisma.nationalUnit.create({ data: { code, name: code } });
    const plain = await prisma.unit.create({ data: { code: 'PLAIN', name: 'Không mã' } });
    const mapped = await prisma.unit.create({ data: { code: 'MAPPED', name: 'Mã U1', nationalUnitCode: 'U1' } });
    const category = await prisma.category.create({ data: { name: 'Thuốc' } });
    const branch = await prisma.branch.create({
      data: { code: 'CN01', name: 'CN', phone: '0900000000', address: 'HN' },
    });

    const cases: {
      key: string;
      source: 'DQG' | 'MANUAL';
      packagings: string[];
      unitId: string;
      puCode: string | null;
    }[] = [
      { key: 'OK', source: 'DQG', packagings: ['U1'], unitId: plain.id, puCode: 'U1' },
      { key: 'FALLBACK', source: 'DQG', packagings: ['U1'], unitId: mapped.id, puCode: null },
      { key: 'MANUAL', source: 'MANUAL', packagings: [], unitId: mapped.id, puCode: 'U1' },
      { key: 'MISSING', source: 'DQG', packagings: ['U1'], unitId: plain.id, puCode: null },
      { key: 'NOT_IN_PACK', source: 'DQG', packagings: ['U1'], unitId: plain.id, puCode: 'U2' },
      { key: 'NO_PACK', source: 'DQG', packagings: [], unitId: mapped.id, puCode: null },
    ];
    const batchIds: string[] = [];
    for (const c of cases) {
      const drug = await prisma.drug.create({
        data: {
          code: `D-${c.key}`,
          name: c.key,
          source: c.source,
          packagings: { create: c.packagings.map((nationalUnitCode, position) => ({ nationalUnitCode, position })) },
        },
      });
      const product = await prisma.product.create({
        data: {
          code: c.key,
          name: c.key,
          type: 'DRUG',
          categoryId: category.id,
          baseUnitId: c.unitId,
          drugId: drug.id,
        },
      });
      await prisma.productUnit.create({
        data: {
          productId: product.id,
          unitId: c.unitId,
          conversionRate: 1,
          salePrice: 1000,
          isBaseUnit: true,
          nationalUnitCode: c.puCode,
        },
      });
      const batch = await prisma.stockBatch.create({
        data: {
          branchId: branch.id,
          productId: product.id,
          batchNumber: `LO-${c.key}`,
          importPrice: 1000,
          expiryDate: new Date('2030-01-01T00:00:00Z'),
        },
      });
      batchIds.push(batch.id);
    }

    const client = prisma as unknown as PrismaService;
    const connection = new DqgConnectionService(client, {} as never, {} as never, {} as never, {} as never);
    const mapping = new DqgMappingService(client, {} as never, {} as never, {} as never, {} as never);
    const builder = new DqgPayloadBuilder(client);

    const count = await connection.countUnmappedDrugs();
    const rows = (await mapping.list({} as never)) as {
      drugCode: string;
      isFullyMapped: boolean;
      nationalUnitId?: never;
    }[];
    const onlyUnmapped = (await mapping.list({ onlyUnmapped: true } as never)) as unknown[];
    const resolved = await (
      builder as unknown as {
        resolveItems(lines: { batchId: string; quantity: number }[]): Promise<{ keptBatchIds: string[] }>;
      }
    ).resolveItems(batchIds.map((batchId) => ({ batchId, quantity: 1 })));

    // NO_PACKAGING: TS = NO_PACKAGING (chưa ghép đủ) nhưng không đếm vào "chưa ghép" và không có trong onlyUnmapped.
    const noPackRow = rows.find((row) => row.drugCode === 'NO_PACK') as { mappingProblem?: string } | undefined;
    expect(noPackRow?.mappingProblem).toBe('NO_PACKAGING');
    const unmappedByRows = rows.filter(
      (row) => !row.isFullyMapped && (row as { mappingProblem?: string }).mappingProblem !== 'NO_PACKAGING',
    ).length;
    expect(
      rows
        .filter((row) => row.isFullyMapped)
        .map((row) => row.drugCode)
        .sort(),
    ).toEqual([...expectedMapped].sort());
    expect(count).toBe(cases.length - expectedMapped.size - 1); // trừ NO_PACK
    expect(count).toBe(unmappedByRows);
    expect(onlyUnmapped).toHaveLength(count);
    // Builder chỉ giữ thuốc DQG đã ghép đủ (mọi ca trên đều có lô, mã thuốc ngắn).
    expect(resolved.keptBatchIds).toHaveLength(expectedMapped.size); // NO_PACK vẫn bị bỏ
  });
});
