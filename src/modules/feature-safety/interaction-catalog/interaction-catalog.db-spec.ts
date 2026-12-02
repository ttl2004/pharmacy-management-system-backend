import { PrismaClient } from '@prisma/client';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { createTestPrisma, resetSchema } from 'src/test-support/db-test';
import { InteractionCatalogQuery } from './dtos/interaction-catalog.dto';
import { InteractionCatalogRepository } from './interaction-catalog.repository';
import { InteractionCatalogService } from './interaction-catalog.service';

/** Danh mục tương tác + ghi chú trên PostgreSQL thật (schema test riêng). */
describe('InteractionCatalogService (db)', () => {
  let prisma: PrismaClient;
  let service: InteractionCatalogService;
  let userId: string;

  const query = (extra: Partial<InteractionCatalogQuery> = {}) =>
    Object.assign(new InteractionCatalogQuery(), { page: 1, limit: 20 }, extra);
  const actor = (): RequestActor => ({ user: { userId, email: 'a@x.vn' } }) as unknown as RequestActor;
  const code = async (p: Promise<unknown>) => ((await p.catch((e: ErrorException) => e)) as ErrorException).errorCode;

  beforeAll(async () => {
    prisma = await createTestPrisma();
    const prismaService = prisma as unknown as PrismaService;
    service = new InteractionCatalogService(new InteractionCatalogRepository(prismaService), prismaService);
  });
  afterAll(async () => prisma.$disconnect());

  beforeEach(async () => {
    await resetSchema(prisma);
    const role = await prisma.role.create({ data: { code: 'ADMIN', name: 'Quản trị', level: 90 } });
    userId = (await prisma.user.create({ data: { fullName: 'Quản lý A', roleId: role.id } })).id;
    await prisma.ddinterDrug.createMany({
      data: [
        { ddinterId: 'DDInter1', name: 'Abacavir' },
        { ddinterId: 'DDInter2', name: 'Warfarin' },
      ],
    });
    await prisma.nationalDrugDdinterMapping.createMany({
      data: [
        {
          registrationNumber: 'VD-1-10',
          drugName: 'Warfarin 5mg',
          drugGroup: 'Hóa dược',
          ingredientOrder: 1,
          ingredientName: 'Warfarin',
          matchMethod: 'exact',
          ddinterId: 'DDInter2',
          ddinterDrug: 'Warfarin',
          needsReview: false,
        },
        {
          registrationNumber: 'VD-1-10',
          drugName: 'Warfarin 5mg',
          drugGroup: 'Hóa dược',
          ingredientOrder: 2,
          ingredientName: 'Vitamin K',
          matchMethod: 'fuzzy_suggestion',
          needsReview: true,
          suggestedDdinterDrug: 'Phytonadione',
        },
        {
          registrationNumber: 'VN-2-20',
          drugName: 'Thuốc lạ',
          drugGroup: 'Đông dược',
          ingredientOrder: 1,
          ingredientName: 'Cao dược liệu',
          matchMethod: 'no_match',
          needsReview: false,
        },
      ],
    });
    await prisma.ddinterInteraction.createMany({
      data: [
        {
          id: 1,
          ddinterIdA: 'DDInter1',
          drugA: 'Abacavir',
          ddinterIdB: 'DDInter2',
          drugB: 'Warfarin',
          level: 'Major',
          interaction: 'x',
          management: 'y',
        },
        { id: 2, ddinterIdA: 'DDInter2', drugA: 'Warfarin', ddinterIdB: 'DDInter3', drugB: 'Zinc', level: 'Minor' },
      ],
    });
    await prisma.drugDiseaseInteraction.createMany({
      data: [
        {
          id: 10,
          drugId: 'DDInter1',
          drugName: 'Abacavir',
          level: 3,
          severity: 'Major',
          diseaseName: 'Bệnh gan',
          description: 'một',
        },
        {
          id: 11,
          drugId: 'DDInter1',
          drugName: 'Abacavir',
          level: 2,
          severity: 'Moderate',
          diseaseName: 'Bệnh gan',
          description: 'hai',
        },
        {
          id: 12,
          drugId: 'DDInter2',
          drugName: 'Warfarin',
          level: 2,
          severity: 'Moderate',
          diseaseName: 'Tim',
          description: 'ba',
        },
      ],
    });
  });

  it('danh sách phân trang, tìm và lọc mức độ', async () => {
    expect((await service.listDrugs(query({ search: 'warf' }))).hits.map((h) => h.ddinterId)).toEqual(['DDInter2']);
    const pairs = await service.listPairs(query({ level: 'Major' }));
    expect(pairs.total).toBe(1);
    expect(pairs.hits[0].noteKey).toBe('DDInter1|DDInter2');
    expect((await service.listPairs(query({ search: 'zinc' }))).total).toBe(1);
    expect((await service.listPairs(query({ level: 'Bậy bạ' }))).total).toBe(2); // mức lạ → bỏ lọc
    const page2 = await service.listPairs(query({ page: 2, limit: 1 }));
    expect(page2.hits.map((h) => h.id)).toEqual([2]);
    expect(page2.totalPages).toBe(2);
  });

  it('nhóm trùng (thuốc + bệnh) có thứ tự riêng, lọc/phân trang không làm đổi thứ tự', async () => {
    const all = await service.listDiseases(query());
    expect(all.hits.map((h) => h.noteKey)).toEqual(['DDInter1|Bệnh gan|1', 'DDInter1|Bệnh gan|2', 'DDInter2|Tim|1']);
    const major = await service.listDiseases(query({ level: 'Moderate', search: 'gan' }));
    expect(major.hits.map((h) => h.noteKey)).toEqual(['DDInter1|Bệnh gan|2']);
  });

  it('ghi chú: tạo → sửa → xoá, theo phiên bản', async () => {
    const key = 'DDInter1|Bệnh gan|2';
    const created = await service.saveNote(
      { kind: 'DISEASE', refKey: key, content: ' lưu ý ', expectedVersion: 0 },
      actor(),
    );
    expect(created).toMatchObject({ content: 'lưu ý', version: 1, updatedByName: 'Quản lý A', stale: false });
    const listed = (await service.listDiseases(query())).hits.find((h) => h.noteKey === key)!;
    expect(listed.note?.content).toBe('lưu ý');
    expect((await service.listDiseases(query())).hits[0].note).toBeNull(); // nhóm trùng khác không dính ghi chú

    const edited = await service.saveNote(
      { kind: 'DISEASE', refKey: key, content: 'mới', expectedVersion: 1 },
      actor(),
    );
    expect(edited?.version).toBe(2);
    expect(
      await service.saveNote({ kind: 'DISEASE', refKey: key, content: '  ', expectedVersion: 2 }, actor()),
    ).toBeNull();
    expect(await prisma.interactionNote.count()).toBe(0);
  });

  it('hai người sửa cùng lúc: người sau bị 1807, không ghi đè', async () => {
    const key = 'DDInter1|DDInter2';
    await service.saveNote({ kind: 'PAIR', refKey: key, content: 'A', expectedVersion: 0 }, actor());
    expect(await code(service.saveNote({ kind: 'PAIR', refKey: key, content: 'B', expectedVersion: 0 }, actor()))).toBe(
      ErrorCode.INTERACTION_NOTE_CONFLICT,
    );
    await service.saveNote({ kind: 'PAIR', refKey: key, content: 'C', expectedVersion: 1 }, actor());
    expect(await code(service.saveNote({ kind: 'PAIR', refKey: key, content: 'D', expectedVersion: 1 }, actor()))).toBe(
      ErrorCode.INTERACTION_NOTE_CONFLICT,
    );
    expect(await code(service.saveNote({ kind: 'PAIR', refKey: key, content: '', expectedVersion: 1 }, actor()))).toBe(
      ErrorCode.INTERACTION_NOTE_CONFLICT,
    );
    expect((await prisma.interactionNote.findFirstOrThrow()).content).toBe('C');
  });

  it('nội dung nguồn đổi sau khi lưu → stale; dòng không còn / khoá sai → 1600', async () => {
    const key = 'DDInter1|Bệnh gan|1';
    await service.saveNote({ kind: 'DISEASE', refKey: key, content: 'n', expectedVersion: 0 }, actor());
    await prisma.drugDiseaseInteraction.update({ where: { id: 10 }, data: { description: 'đã đổi' } });
    expect((await service.listDiseases(query())).hits[0].note?.stale).toBe(true);
    // Lưu lại thì hết stale.
    await service.saveNote({ kind: 'DISEASE', refKey: key, content: 'n2', expectedVersion: 1 }, actor());
    expect((await service.listDiseases(query())).hits[0].note?.stale).toBe(false);

    for (const [kind, refKey] of [
      ['DRUG', 'DDInter99'],
      ['PAIR', 'DDInter1|DDInter99'],
      ['PAIR', 'DDInter2|DDInter1'], // sai chiều (khoá đúng là DDInter1|DDInter2)
      ['DISEASE', 'DDInter1|Bệnh gan|1e300'],
      ['DISEASE', 'DDInter1|Bệnh gan|9'],
      ['FOOD', 'bậy'],
    ] as const) {
      expect(await code(service.saveNote({ kind, refKey, content: 'x', expectedVersion: 0 }, actor()))).toBe(
        ErrorCode.RECORD_NOT_FOUND,
      );
    }
  });

  it('đổi mức độ ở nguồn cũng làm ghi chú thành stale', async () => {
    const key = 'DDInter1|DDInter2';
    await service.saveNote({ kind: 'PAIR', refKey: key, content: 'n', expectedVersion: 0 }, actor());
    await prisma.ddinterInteraction.update({ where: { id: 1 }, data: { level: 'Moderate' } });
    expect((await service.listPairs(query())).hits[0].note?.stale).toBe(true);
  });

  it('ghi chú sống sót khi nạp lại dữ liệu nguồn (id đổi)', async () => {
    const key = 'DDInter1|Bệnh gan|2';
    await service.saveNote({ kind: 'DISEASE', refKey: key, content: 'giữ', expectedVersion: 0 }, actor());
    await prisma.drugDiseaseInteraction.deleteMany();
    await prisma.drugDiseaseInteraction.createMany({
      data: [
        {
          id: 500,
          drugId: 'DDInter1',
          drugName: 'Abacavir',
          level: 3,
          severity: 'Major',
          diseaseName: 'Bệnh gan',
          description: 'một',
        },
        {
          id: 501,
          drugId: 'DDInter1',
          drugName: 'Abacavir',
          level: 2,
          severity: 'Moderate',
          diseaseName: 'Bệnh gan',
          description: 'hai',
        },
      ],
    });
    const hit = (await service.listDiseases(query())).hits.find((h) => h.noteKey === key)!;
    expect(hit.id).toBe(501);
    expect(hit.note).toMatchObject({ content: 'giữ', stale: false });
  });

  it('ghi chú mất liên kết: liệt kê đúng những dòng nguồn không còn, xoá được, không xoá nhầm ghi chú còn nguồn', async () => {
    const save = (kind: 'DRUG' | 'PAIR' | 'DISEASE', refKey: string) =>
      service.saveNote({ kind, refKey, content: `n-${refKey}`, expectedVersion: 0 }, actor());
    await save('DRUG', 'DDInter1');
    await save('PAIR', 'DDInter1|DDInter2');
    await save('DISEASE', 'DDInter1|Bệnh gan|1');
    await save('DISEASE', 'DDInter1|Bệnh gan|2');
    expect((await service.listOrphanNotes(query())).total).toBe(0);

    // Nạp lại nguồn: bỏ cặp, bỏ dòng thứ 2 của nhóm trùng, bỏ hoạt chất.
    await prisma.ddinterInteraction.delete({ where: { id: 1 } });
    await prisma.drugDiseaseInteraction.delete({ where: { id: 11 } });
    await prisma.ddinterDrug.delete({ where: { ddinterId: 'DDInter1' } });

    const orphans = await service.listOrphanNotes(query());
    expect(orphans.hits.map((h) => h.refKey).sort()).toEqual(['DDInter1', 'DDInter1|Bệnh gan|2', 'DDInter1|DDInter2']);
    expect((await service.listOrphanNotes(query({ page: 2, limit: 2 }))).hits).toHaveLength(1);

    const target = orphans.hits[0];
    expect(await code(service.deleteOrphanNote(target.id, target.version + 1))).toBe(
      ErrorCode.INTERACTION_NOTE_CONFLICT,
    );
    await service.deleteOrphanNote(target.id, target.version);
    expect((await service.listOrphanNotes(query())).total).toBe(2);
    expect(await code(service.deleteOrphanNote(target.id, 1))).toBe(ErrorCode.RECORD_NOT_FOUND);

    const alive = await prisma.interactionNote.findFirstOrThrow({ where: { refKey: 'DDInter1|Bệnh gan|1' } });
    expect(await code(service.deleteOrphanNote(alive.id, alive.version))).toBe(ErrorCode.HTTP_BAD_REQUEST);
  });

  it('ánh xạ thuốc → hoạt chất: mỗi thuốc một dòng, gộp hoạt chất, tìm / lọc trạng thái / phân trang theo thuốc', async () => {
    const all = await service.listMappings(query());
    expect(all.total).toBe(2); // 3 dòng nguồn nhưng chỉ 2 thuốc
    expect(all.hits.map((h) => h.noteKey)).toEqual(['VD-1-10', 'VN-2-20']);
    expect(all.hits[0]).toMatchObject({ registrationNumber: 'VD-1-10', drugName: 'Warfarin 5mg' });
    expect(all.hits[0].ingredients.map((i) => [i.order, i.name, i.ddinterDrug])).toEqual([
      [1, 'Warfarin', 'Warfarin'],
      [2, 'Vitamin K', null],
    ]);
    expect(all.hits[0].ingredients[1]).toMatchObject({ needsReview: true });
    // Chỉ các cột cần hiển thị: không lộ nhóm thuốc, văn bản thô...
    expect(JSON.stringify(all.hits[0])).not.toMatch(
      /drugGroup|ingredientTextRaw|Hóa dược|suggested|matchMethod|Phytonadione/,
    );

    // Tìm theo một hoạt chất vẫn ra cả thuốc với đủ các hoạt chất của nó.
    const byIngredient = await service.listMappings(query({ search: 'vitamin' }));
    expect(byIngredient.hits.map((h) => h.noteKey)).toEqual(['VD-1-10']);
    expect(byIngredient.hits[0].ingredients).toHaveLength(2);
    expect((await service.listMappings(query({ search: 'vn-2' }))).total).toBe(1);
    expect((await service.listMappings(query({ search: 'warfarin 5' }))).total).toBe(1); // 2 dòng nguồn → 1 thuốc

    // Trạng thái tính trên tất cả hoạt chất của thuốc: VD-1-10 còn "Vitamin K" chưa khớp nên không phải MATCHED.
    expect((await service.listMappings(query({ level: 'MATCHED' }))).total).toBe(0);
    expect((await service.listMappings(query({ level: 'UNMATCHED' }))).hits.map((h) => h.noteKey)).toEqual([
      'VD-1-10',
      'VN-2-20',
    ]);
    expect((await service.listMappings(query({ level: 'REVIEW' }))).hits.map((h) => h.noteKey)).toEqual(['VD-1-10']);
    expect((await service.listMappings(query({ level: 'Bậy bạ' }))).total).toBe(2); // trạng thái lạ → bỏ lọc
    // Tìm + lọc phối hợp: lọc xét cả các hoạt chất không khớp từ khoá của thuốc đó.
    expect((await service.listMappings(query({ search: 'warfarin', level: 'UNMATCHED' }))).total).toBe(1);

    const page2 = await service.listMappings(query({ page: 2, limit: 1 }));
    expect(page2.hits.map((h) => h.noteKey)).toEqual(['VN-2-20']);
    expect(page2.totalPages).toBe(2);
  });

  it('thuốc khớp đủ hoạt chất → MATCHED', async () => {
    await prisma.nationalDrugDdinterMapping.update({
      where: { registrationNumber_ingredientOrder: { registrationNumber: 'VD-1-10', ingredientOrder: 2 } },
      data: { matchMethod: 'exact', ddinterId: 'DDInter1', ddinterDrug: 'Abacavir', needsReview: false },
    });
    expect((await service.listMappings(query({ level: 'MATCHED' }))).hits.map((h) => h.noteKey)).toEqual(['VD-1-10']);
    expect((await service.listMappings(query({ level: 'REVIEW' }))).total).toBe(0);
  });

  it('ghi chú cho một thuốc ánh xạ: lưu, stale khi kết quả ghép đổi, khoá sai → 1600, mất liên kết → liệt kê và xoá', async () => {
    const key = 'VD-1-10';
    const saved = await service.saveNote(
      { kind: 'MAPPING', refKey: key, content: 'Cần kiểm tra', expectedVersion: 0 },
      actor(),
    );
    expect(saved).toMatchObject({ content: 'Cần kiểm tra', version: 1, stale: false });
    expect((await service.listMappings(query())).hits.find((h) => h.noteKey === key)?.note?.content).toBe(
      'Cần kiểm tra',
    );
    expect((await service.listMappings(query())).hits.find((h) => h.noteKey === 'VN-2-20')?.note).toBeNull();

    // Một hoạt chất của thuốc được ghép khác đi → nhắc xem lại ghi chú.
    await prisma.nationalDrugDdinterMapping.update({
      where: { registrationNumber_ingredientOrder: { registrationNumber: 'VD-1-10', ingredientOrder: 2 } },
      data: { matchMethod: 'exact', ddinterId: 'DDInter1', ddinterDrug: 'Abacavir', needsReview: false },
    });
    expect((await service.listMappings(query())).hits.find((h) => h.noteKey === key)?.note?.stale).toBe(true);

    for (const refKey of ['KHONG-CO', ' VD-1-10', 'VD-1-10|1', '']) {
      expect(await code(service.saveNote({ kind: 'MAPPING', refKey, content: 'x', expectedVersion: 0 }, actor()))).toBe(
        ErrorCode.RECORD_NOT_FOUND,
      );
    }

    expect((await service.listOrphanNotes(query())).total).toBe(0);
    await prisma.nationalDrugDdinterMapping.deleteMany({ where: { registrationNumber: 'VD-1-10' } });
    const orphans = await service.listOrphanNotes(query());
    expect(orphans.hits.map((h) => [h.kind, h.refKey])).toEqual([['MAPPING', key]]);
    await service.deleteOrphanNote(orphans.hits[0].id, orphans.hits[0].version);
    expect((await service.listOrphanNotes(query())).total).toBe(0);
  });
});
