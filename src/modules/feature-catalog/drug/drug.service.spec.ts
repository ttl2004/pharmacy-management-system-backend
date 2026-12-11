import { RecordStatus } from '@prisma/client';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { DrugService } from './drug.service';

function makeService(repositoryOverrides: Record<string, jest.Mock> = {}) {
  const repository = {
    findManyWithPagination: jest.fn().mockResolvedValue({ hits: [], total: 0, page: 1, totalPages: 0, limit: 10 }),
    findOne: jest.fn(),
    findLeafletPageIds: jest.fn().mockResolvedValue({ ids: [], total: 0 }),
    findManyByIds: jest.fn().mockResolvedValue([]),
    findPackagings: jest.fn().mockResolvedValue([]),
    findLatestExtracted: jest.fn().mockResolvedValue([]),
    ...repositoryOverrides,
  };
  const service = new DrugService(repository as never);
  return { service, repository };
}

describe('DrugService — danh sách', () => {
  it('mặc định sắp theo tên, tìm trên mã/tên/thành phần/số đăng ký', async () => {
    const { service, repository } = makeService();

    await service.list({ page: 1, limit: 10, search: 'para', isPrescription: false });

    expect(repository.findManyWithPagination).toHaveBeenCalledWith(
      { isPrescription: false },
      expect.objectContaining({
        sort: 'name:asc,id:asc',
        search: 'para',
        searchFields: ['code', 'name', 'ingredients', 'registrationNumber'],
      }),
    );
  });

  it('đường Prisma cũ luôn thêm id làm tiêu chí phụ để lật trang không trùng/sót khi trùng tên', async () => {
    const { service, repository } = makeService();

    await service.list({ page: 1, limit: 10, sort: 'code:desc' });
    await service.list({ page: 1, limit: 10, sort: 'id:desc' });

    expect(repository.findManyWithPagination).toHaveBeenNthCalledWith(
      1,
      {},
      expect.objectContaining({ sort: 'code:desc,id:asc' }),
    );
    expect(repository.findManyWithPagination).toHaveBeenNthCalledWith(
      2,
      {},
      expect.objectContaining({ sort: 'id:desc' }),
    );
  });

  it('kèm số quy cách đóng gói của thuốc (`_count.packagings`) để form hàng hoá cảnh báo', async () => {
    const { service, repository } = makeService();

    await service.list({ page: 1, limit: 10 });

    expect(repository.findManyWithPagination).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ relations: expect.objectContaining({ _count: { select: { packagings: true } } }) }),
    );
  });

  it('lọc theo trạng thái khi client gửi', async () => {
    const { service, repository } = makeService();

    await service.list({ page: 1, limit: 10, status: RecordStatus.INACTIVE });

    expect(repository.findManyWithPagination).toHaveBeenCalledWith(
      { status: RecordStatus.INACTIVE },
      expect.anything(),
    );
  });

  it('chi tiết kèm số quy cách đóng gói (`_count.packagings`)', async () => {
    const { service, repository } = makeService({ findOne: jest.fn().mockResolvedValue({ id: 'd1' }) });

    await service.getDetail('d1');

    expect(repository.findOne).toHaveBeenCalledWith(
      { id: 'd1' },
      { relations: expect.objectContaining({ _count: { select: { packagings: true } } }) },
    );
  });

  it('chi tiết không tồn tại thì báo RECORD_NOT_FOUND', async () => {
    const { service } = makeService({ findOne: jest.fn().mockResolvedValue(null) });

    await expect(service.getDetail('khong-co')).rejects.toMatchObject({ errorCode: ErrorCode.RECORD_NOT_FOUND });
  });
});

describe('DrugService — HDSD, đơn vị tính', () => {
  const unit = (drugId: string, position: number, code: string, name: string, gtin: string | null = null) => ({
    drugId,
    position,
    nationalUnitCode: code,
    gtin,
    nationalUnit: { name },
  });
  const finalFields = { quy_cach_dong_goi: ' Hộp 10 vỉ ', chi_dinh: 'Hạ sốt', bao_quan: '', than_trong: '   ' };

  it('không gửi leafletPriority/leafletLevels: đường Prisma cũ, không gọi SQL cấp độ', async () => {
    const { service, repository } = makeService();

    await service.list({ page: 1, limit: 10 });

    expect(repository.findLeafletPageIds).not.toHaveBeenCalled();
    expect(repository.findManyWithPagination).toHaveBeenCalled();
  });

  it('leafletPriority=true: sắp theo cấp độ rồi theo sort, giữ bộ lọc/tìm kiếm, dạng phân trang cũ', async () => {
    const { service, repository } = makeService({
      findLeafletPageIds: jest.fn().mockResolvedValue({ ids: ['d2', 'd1'], total: 45 }),
      findManyByIds: jest.fn().mockResolvedValue([{ id: 'd2' }, { id: 'd1' }]),
    });

    const result = await service.list({
      page: 2,
      limit: 20,
      search: 'para',
      isPrescription: true,
      leafletPriority: true,
    });

    expect(repository.findLeafletPageIds).toHaveBeenCalledWith({
      filter: { isPrescription: true },
      search: 'para',
      searchFields: ['code', 'name', 'ingredients', 'registrationNumber'],
      sort: 'name:asc',
      page: 2,
      limit: 20,
      priority: true,
      levels: undefined,
    });
    expect(repository.findManyWithPagination).not.toHaveBeenCalled();
    expect(result).toMatchObject({ total: 45, page: 2, limit: 20, totalPages: 3 });
    expect(result.hits.map((hit) => hit.id)).toEqual(['d2', 'd1']);
  });

  it('chỉ có leafletLevels (không priority): lọc theo cấp, priority=false', async () => {
    const { service, repository } = makeService();

    await service.list({ page: 1, limit: 10, leafletLevels: ['NONE'], sort: 'code:desc' });

    expect(repository.findLeafletPageIds).toHaveBeenCalledWith(
      expect.objectContaining({ priority: false, levels: ['NONE'], sort: 'code:desc' }),
    );
  });

  it('dữ liệu kèm chỉ truy vấn theo drugId của trang', async () => {
    const { service, repository } = makeService({
      findManyWithPagination: jest
        .fn()
        .mockResolvedValue({ hits: [{ id: 'a' }, { id: 'b' }], total: 54000, page: 1, totalPages: 2700, limit: 20 }),
    });

    await service.list({ page: 1, limit: 20 });

    expect(repository.findPackagings).toHaveBeenCalledWith(['a', 'b']);
    expect(repository.findLatestExtracted).toHaveBeenCalledWith(['a', 'b']);
  });

  it('hit: leafletLevel, units theo position (tên rỗng -> mã), quy cách từ HDSD; hit không HDSD/không đơn vị gọn', async () => {
    const { service } = makeService({
      findManyWithPagination: jest.fn().mockResolvedValue({
        hits: [
          { id: 'a', leafletLevel: 0 },
          { id: 'b', leafletLevel: 1 },
          { id: 'c', leafletLevel: 2 },
        ],
        total: 3,
        page: 1,
        totalPages: 1,
        limit: 10,
      }),
      findPackagings: jest.fn().mockResolvedValue([unit('a', 2, 'U2', '', 'G2'), unit('a', 1, 'U1', 'Vỉ', 'G1')]),
      findLatestExtracted: jest
        .fn()
        .mockResolvedValue([{ drugId: 'a', version: 3, attachedAt: new Date('2026-01-02'), finalFields }]),
    });

    const { hits } = await service.list({ page: 1, limit: 10 });

    expect(hits[0]).toMatchObject({
      leafletLevel: 'EXTRACTED',
      leafletPackagingSpec: 'Hộp 10 vỉ',
      units: [
        { position: 1, code: 'U1', name: 'Vỉ', gtin: 'G1' },
        { position: 2, code: 'U2', name: 'U2', gtin: 'G2' },
      ],
    });
    expect(hits[1]).toMatchObject({ leafletLevel: 'ATTACHED', leafletPackagingSpec: null, units: [] });
    expect(hits[2]).toMatchObject({ leafletLevel: 'NONE', leafletPackagingSpec: null, units: [] });
  });

  it('quy cách rỗng trong HDSD -> null', async () => {
    const { service } = makeService({
      findManyWithPagination: jest
        .fn()
        .mockResolvedValue({ hits: [{ id: 'a', leafletLevel: 0 }], total: 1, page: 1, totalPages: 1, limit: 10 }),
      findLatestExtracted: jest
        .fn()
        .mockResolvedValue([{ drugId: 'a', version: 1, attachedAt: null, finalFields: { quy_cach_dong_goi: '  ' } }]),
    });

    const { hits } = await service.list({ page: 1, limit: 10 });

    expect(hits[0].leafletPackagingSpec).toBeNull();
    expect(hits[0].leafletLevel).toBe('EXTRACTED');
  });

  it('chi tiết: leaflet ánh xạ khoá OCR -> 12 trường, trống -> null, giữ trường cũ', async () => {
    const attachedAt = new Date('2026-01-02');
    const { service } = makeService({
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 'a', name: 'Para', leafletLevel: 0, products: [], _count: { packagings: 1 } }),
      findPackagings: jest.fn().mockResolvedValue([unit('a', 1, 'U1', 'Vỉ')]),
      findLatestExtracted: jest
        .fn()
        .mockResolvedValue([
          { drugId: 'a', version: 4, attachedAt, finalFields: { ...finalFields, so_dang_ky: 'VD-1', ten_thuoc: 'X' } },
        ]),
    });

    const detail = await service.getDetail('a');

    expect(detail).toMatchObject({
      id: 'a',
      name: 'Para',
      products: [],
      _count: { packagings: 1 },
      leafletLevel: 'EXTRACTED',
    });
    expect(detail.units).toEqual([{ position: 1, code: 'U1', name: 'Vỉ', gtin: null }]);
    expect(detail.leaflet).toEqual({
      version: 4,
      attachedAt,
      fields: {
        dosageFormText: null,
        packagingSpec: 'Hộp 10 vỉ',
        indications: 'Hạ sốt',
        contraindications: null,
        dosage: null,
        sideEffects: null,
        warnings: null,
        storage: null,
        interactions: null,
        pregnancyLactation: null,
        overdose: null,
        shelfLife: null,
      },
    });
  });

  it('chi tiết thuốc chưa có HDSD: leaflet null, level NONE, units rỗng', async () => {
    const { service } = makeService({ findOne: jest.fn().mockResolvedValue({ id: 'a', leafletLevel: 2 }) });

    const detail = await service.getDetail('a');

    expect(detail).toMatchObject({ leaflet: null, leafletLevel: 'NONE', units: [] });
  });

  it('chi tiết thuốc chỉ gắn HDSD (chưa trích): level ATTACHED, leaflet null', async () => {
    const { service } = makeService({
      findOne: jest.fn().mockResolvedValue({ id: 'a', leafletLevel: 1 }),
    });

    expect(await service.getDetail('a')).toMatchObject({ leaflet: null, leafletLevel: 'ATTACHED' });
  });
});

describe('DrugService — quy cách đóng gói của thuốc MANUAL', () => {
  const row = (finalFields: unknown) => ({ drugId: 'a', version: 1, attachedAt: null, finalFields });
  const listOne = (drug: object, latest: unknown[]) =>
    makeService({
      findManyWithPagination: jest
        .fn()
        .mockResolvedValue({
          hits: [{ id: 'a', leafletLevel: 0, ...drug }],
          total: 1,
          page: 1,
          totalPages: 1,
          limit: 10,
        }),
      findLatestExtracted: jest.fn().mockResolvedValue(latest),
    });

  it('list: MANUAL không có quy cách trong HDSD -> lấy cột drugs.packagingSpec', async () => {
    const { service } = listOne({ source: 'MANUAL', packagingSpec: ' Hộp 5 vỉ ' }, [row({ chi_dinh: 'x' })]);
    expect((await service.list({ page: 1, limit: 10 })).hits[0].leafletPackagingSpec).toBe('Hộp 5 vỉ');
  });

  it('list: MANUAL không có HDSD nào -> vẫn lấy cột', async () => {
    const { service } = listOne({ source: 'MANUAL', packagingSpec: 'Hộp 5 vỉ' }, []);
    expect((await service.list({ page: 1, limit: 10 })).hits[0].leafletPackagingSpec).toBe('Hộp 5 vỉ');
  });

  it('list: MANUAL có quy cách trong HDSD -> ưu tiên HDSD', async () => {
    const { service } = listOne({ source: 'MANUAL', packagingSpec: 'Cột' }, [row({ quy_cach_dong_goi: 'HDSD' })]);
    expect((await service.list({ page: 1, limit: 10 })).hits[0].leafletPackagingSpec).toBe('HDSD');
  });

  it('list: DQG không fallback về cột', async () => {
    const { service } = listOne({ source: 'DQG', packagingSpec: 'Cột' }, [row({ chi_dinh: 'x' })]);
    expect((await service.list({ page: 1, limit: 10 })).hits[0].leafletPackagingSpec).toBeNull();
  });

  it('detail: MANUAL thiếu quy cách trong HDSD -> leaflet.fields.packagingSpec lấy từ cột; DQG thì không', async () => {
    const manual = makeService({
      findOne: jest.fn().mockResolvedValue({ id: 'a', leafletLevel: 0, source: 'MANUAL', packagingSpec: 'Hộp 5 vỉ' }),
      findLatestExtracted: jest.fn().mockResolvedValue([row({ chi_dinh: 'x' })]),
    });
    expect((await manual.service.getDetail('a')).leaflet?.fields.packagingSpec).toBe('Hộp 5 vỉ');

    const dqg = makeService({
      findOne: jest.fn().mockResolvedValue({ id: 'a', leafletLevel: 0, source: 'DQG', packagingSpec: 'Cột' }),
      findLatestExtracted: jest.fn().mockResolvedValue([row({ chi_dinh: 'x' })]),
    });
    expect((await dqg.service.getDetail('a')).leaflet?.fields.packagingSpec).toBeNull();
  });

  it('detail: MANUAL không có version trích -> leaflet vẫn null, packagingSpec của thuốc giữ nguyên', async () => {
    const { service } = makeService({
      findOne: jest.fn().mockResolvedValue({ id: 'a', leafletLevel: 2, source: 'MANUAL', packagingSpec: 'Hộp 5 vỉ' }),
    });
    expect(await service.getDetail('a')).toMatchObject({ leaflet: null, packagingSpec: 'Hộp 5 vỉ' });
  });
});
