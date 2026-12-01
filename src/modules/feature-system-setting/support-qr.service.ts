import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';

/** Thư mục lưu ảnh QR Zalo (trong `data/` của BE). Test truyền thư mục tạm qua token này. */
export const SUPPORT_QR_DIR = Symbol('SUPPORT_QR_DIR');
export const DEFAULT_SUPPORT_QR_DIR = join(process.cwd(), 'data', 'support-qr');
export const SUPPORT_QR_AUDIT_ENTITY_ID = '00000000-0000-4000-8000-000000000003';

const BASE_NAME = 'zalo-qr';
const MAX_BYTES = 2 * 1024 * 1024;
const DATA_URL = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/;

type Kind = 'png' | 'jpg' | 'webp';
const CONTENT_TYPE: Record<Kind, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

/** Nhận dạng định dạng theo byte đầu tệp — không tin phần `data:image/...` client khai. */
function sniff(bytes: Buffer): Kind | null {
  if (bytes.length > 8 && bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.length > 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return 'webp';
  }
  return null;
}

export interface SupportQrInfo {
  /** true = đã có ảnh do quản trị tải lên; false = FE dùng ảnh mặc định đóng gói sẵn. */
  hasCustom: boolean;
  /** Dùng làm tham số chống cache ở URL ảnh. */
  updatedAt: string | null;
}

/**
 * Ảnh QR Zalo của kỹ thuật viên cho trang "Góp ý / Báo lỗi". Một tệp duy nhất `data/support-qr/zalo-qr.<đuôi>`:
 * ghi tệp mới (qua tệp tạm + rename) rồi mới xoá tệp cũ khác đuôi, nên lỗi giữa chừng vẫn còn một ảnh dùng được.
 * Các thao tác ghi xếp hàng tuần tự để hai lần đổi cùng lúc không để lại hai tệp.
 */
@Injectable()
export class SupportQrService {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    @Optional() @Inject(SUPPORT_QR_DIR) private readonly dir: string = DEFAULT_SUPPORT_QR_DIR,
  ) {}

  async info(): Promise<SupportQrInfo> {
    const file = await this.findFile();
    return file
      ? { hasCustom: true, updatedAt: (await stat(join(this.dir, file))).mtime.toISOString() }
      : { hasCustom: false, updatedAt: null };
  }

  async read(): Promise<{ buffer: Buffer; contentType: string }> {
    const file = await this.findFile();
    if (!file) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Chưa có ảnh QR tuỳ chỉnh' });
    return { buffer: await readFile(join(this.dir, file)), contentType: CONTENT_TYPE[file.split('.')[1] as Kind] };
  }

  /** Thay ảnh: xoá ảnh cũ, đưa ảnh mới vào. */
  async replace(dataUrl: string, actor: RequestActor): Promise<SupportQrInfo> {
    const match = DATA_URL.exec(dataUrl);
    if (!match) throw this.badRequest('Ảnh phải là tệp PNG, JPEG hoặc WEBP');
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length === 0) throw this.badRequest('Ảnh rỗng');
    if (bytes.length > MAX_BYTES) throw this.badRequest('Ảnh vượt quá 2MB');
    const kind = sniff(bytes);
    if (!kind) throw this.badRequest('Nội dung tệp không phải ảnh PNG, JPEG hoặc WEBP');

    return this.exclusive(async () => {
      const before = await this.findFile();
      await mkdir(this.dir, { recursive: true });
      const target = `${BASE_NAME}.${kind}`;
      const temp = join(this.dir, `.tmp-${randomUUID()}`);
      await writeFile(temp, bytes);
      await rename(temp, join(this.dir, target));
      await this.removeOthers(target);
      await this.record(actor, { hasCustom: before !== null }, { hasCustom: true, bytes: bytes.length });
      return this.info();
    });
  }

  /** Quay về ảnh mặc định: xoá ảnh tuỳ chỉnh. */
  async remove(actor: RequestActor): Promise<SupportQrInfo> {
    return this.exclusive(async () => {
      const before = await this.findFile();
      if (before) {
        await this.removeOthers(null);
        await this.record(actor, { hasCustom: true }, { hasCustom: false });
      }
      return this.info();
    });
  }

  private async findFile(): Promise<string | null> {
    try {
      const names = await readdir(this.dir);
      return names.find((n) => /^zalo-qr\.(png|jpg|webp)$/.test(n)) ?? null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  /** Xoá mọi tệp ảnh QR trừ `keep` (null = xoá hết) và tệp tạm sót lại. */
  private async removeOthers(keep: string | null): Promise<void> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    await Promise.all(
      names
        .filter((n) => n !== keep && (/^zalo-qr\.(png|jpg|webp)$/.test(n) || n.startsWith('.tmp-')))
        .map((n) => unlink(join(this.dir, n)).catch(() => undefined)),
    );
  }

  private record(actor: RequestActor, before: Record<string, boolean>, after: Record<string, boolean | number>) {
    return this.prisma.$transaction((tx) =>
      this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'SYSTEM_SETTING.UPDATED',
          entityType: 'system_setting',
          entityId: SUPPORT_QR_AUDIT_ENTITY_ID,
          entityLabel: 'Ảnh QR Zalo hỗ trợ',
          branchIds: [],
          before,
          after,
        },
      ]),
    );
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private badRequest(message: string): ErrorException {
    return new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message });
  }
}
