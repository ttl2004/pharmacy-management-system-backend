import { PrismaClient } from '@prisma/client';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import type { PrismaService } from 'src/common/databases/prisma.service';
import type { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { createTestPrisma, resetSchema } from 'src/test-support/db-test';
import { SupportLinksService } from './support-links.service';

describe('SupportLinksService (db)', () => {
  let prisma: PrismaClient;
  let service: SupportLinksService;
  const record = jest.fn();
  const actor = { user: { userId: 'u1' } } as unknown as RequestActor;

  beforeAll(async () => {
    prisma = await createTestPrisma();
    service = new SupportLinksService(prisma as unknown as PrismaService, { record } as never);
  });
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => {
    await resetSchema(prisma);
    record.mockReset();
  });

  const views = async () => (await service.list()).map(({ label, url }) => ({ label, url }));

  it('chưa có kênh nào → danh sách rỗng', async () => {
    expect(await service.list()).toEqual([]);
  });

  it('lưu cả danh sách, đọc lại đúng thứ tự, ghi audit trước/sau', async () => {
    await service.replaceAll(
      [
        { label: 'Zalo', url: 'https://zalo.me/1' },
        { label: 'Facebook', url: 'https://fb.com/a' },
      ],
      actor,
    );
    expect(await views()).toEqual([
      { label: 'Zalo', url: 'https://zalo.me/1' },
      { label: 'Facebook', url: 'https://fb.com/a' },
    ]);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('đổi thứ tự, đổi link, xoá bớt; dán lại link cũ vẫn lưu được', async () => {
    await service.replaceAll(
      [
        { label: 'A', url: 'https://a.vn/1' },
        { label: 'B', url: 'https://b.vn/1' },
      ],
      actor,
    );
    await service.replaceAll([{ label: 'B', url: 'https://b.vn/1' }], actor);
    expect(await views()).toEqual([{ label: 'B', url: 'https://b.vn/1' }]);
    await service.replaceAll(
      [
        { label: 'B2', url: 'https://b.vn/2' },
        { label: 'A', url: 'https://a.vn/1' },
      ],
      actor,
    );
    expect(await views()).toEqual([
      { label: 'B2', url: 'https://b.vn/2' },
      { label: 'A', url: 'https://a.vn/1' },
    ]);
  });

  it('danh sách rỗng = xoá hết', async () => {
    await service.replaceAll([{ label: 'A', url: 'https://a.vn/1' }], actor);
    await service.replaceAll([], actor);
    expect(await service.list()).toEqual([]);
  });

  it('danh sách sai → giữ nguyên danh sách cũ', async () => {
    await service.replaceAll([{ label: 'A', url: 'https://a.vn/1' }], actor);
    const err = (await service
      .replaceAll([{ label: 'X', url: 'javascript:alert(1)' }], actor)
      .catch((e: ErrorException) => e)) as ErrorException;
    expect(err.errorCode).toBe(ErrorCode.HTTP_BAD_REQUEST);
    expect(await views()).toEqual([{ label: 'A', url: 'https://a.vn/1' }]);
  });
});
