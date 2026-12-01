import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import type { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { SupportQrService } from './support-qr.service';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png-body')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpg-body')]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 ')]);
const url = (mime: string, bytes: Buffer) => `data:image/${mime};base64,${bytes.toString('base64')}`;
const actor = { user: { userId: 'u1' } } as unknown as RequestActor;

describe('SupportQrService', () => {
  let dir: string;
  const record = jest.fn();
  let service: SupportQrService;

  beforeEach(async () => {
    dir = join(await mkdtemp(join(tmpdir(), 'qr-')), 'support-qr'); // thư mục chưa tồn tại: service tự tạo
    record.mockReset();
    const prisma = { $transaction: (fn: (tx: unknown) => unknown) => fn({}) };
    service = new SupportQrService(prisma as never, { record } as never, dir);
  });
  afterEach(() => rm(join(dir, '..'), { recursive: true, force: true }));

  const code = async (p: Promise<unknown>) => ((await p.catch((e: ErrorException) => e)) as ErrorException).errorCode;

  it('chưa có ảnh: hasCustom=false, đọc ảnh → 1600', async () => {
    expect(await service.info()).toEqual({ hasCustom: false, updatedAt: null });
    expect(await code(service.read())).toBe(ErrorCode.RECORD_NOT_FOUND);
  });

  it('tải ảnh lên rồi đọc lại đúng byte và đúng loại', async () => {
    const info = await service.replace(url('png', PNG), actor);
    expect(info.hasCustom).toBe(true);
    expect(info.updatedAt).toEqual(expect.any(String));
    const { buffer, contentType } = await service.read();
    expect(buffer.equals(PNG)).toBe(true);
    expect(contentType).toBe('image/png');
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('đổi ảnh: ảnh cũ bị xoá (kể cả khác đuôi), thư mục chỉ còn một tệp, không sót tệp tạm', async () => {
    await service.replace(url('png', PNG), actor);
    await service.replace(url('jpeg', JPG), actor);
    expect(await readdir(dir)).toEqual(['zalo-qr.jpg']);
    await service.replace(url('webp', WEBP), actor);
    expect(await readdir(dir)).toEqual(['zalo-qr.webp']);
    expect((await service.read()).contentType).toBe('image/webp');
  });

  it('hai lần đổi cùng lúc vẫn chỉ còn một tệp', async () => {
    await Promise.all([service.replace(url('png', PNG), actor), service.replace(url('jpeg', JPG), actor)]);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it('từ chối ảnh sai: không phải data URL, đuôi giả, rỗng, quá 2MB — ảnh cũ giữ nguyên', async () => {
    await service.replace(url('png', PNG), actor);
    expect(await code(service.replace('xyz', actor))).toBe(ErrorCode.HTTP_BAD_REQUEST);
    expect(await code(service.replace(url('png', Buffer.from('không phải ảnh')), actor))).toBe(
      ErrorCode.HTTP_BAD_REQUEST,
    );
    expect(await code(service.replace(url('gif', PNG), actor))).toBe(ErrorCode.HTTP_BAD_REQUEST);
    expect(await code(service.replace('data:image/png;base64,', actor))).toBe(ErrorCode.HTTP_BAD_REQUEST);
    expect(await code(service.replace(url('png', Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)])), actor))).toBe(
      ErrorCode.HTTP_BAD_REQUEST,
    );
    expect((await service.read()).buffer.equals(PNG)).toBe(true);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('xoá ảnh tuỳ chỉnh quay về mặc định; xoá khi chưa có thì không ghi nhật ký', async () => {
    await service.remove(actor);
    expect(record).not.toHaveBeenCalled();
    await service.replace(url('png', PNG), actor);
    expect(await service.remove(actor)).toEqual({ hasCustom: false, updatedAt: null });
    expect(await readdir(dir)).toEqual([]);
    expect(record).toHaveBeenCalledTimes(2);
  });
});
