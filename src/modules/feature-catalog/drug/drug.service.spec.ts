import { RecordStatus } from '@prisma/client';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { DrugService } from './drug.service';

function makeService(repositoryOverrides: Record<string, jest.Mock> = {}) {
  const repository = {
    findManyWithPagination: jest.fn().mockResolvedValue({ hits: [], total: 0, page: 1, totalPages: 0, limit: 10 }),
    findOne: jest.fn(),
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
        sort: 'name:asc',
        search: 'para',
        searchFields: ['code', 'name', 'ingredients', 'registrationNumber'],
      }),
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
