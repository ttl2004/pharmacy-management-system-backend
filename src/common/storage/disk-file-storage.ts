import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { FileStorage, PRIVATE_KEY_PREFIX, PRIVATE_UPLOAD_ROOT, StoredFile } from './file-storage';

/** Ghi tệp xuống đĩa; `@fastify/static` phục vụ thư mục gốc ở `/uploads/`. Tệp riêng tư nằm ở thư mục khác. */
export class DiskFileStorage extends FileStorage {
  constructor(
    private readonly root: string,
    private readonly privateRoot: string = PRIVATE_UPLOAD_ROOT,
  ) {
    super();
  }

  async put(key: string, body: Buffer): Promise<void> {
    const path = this.pathOf(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }

  /** Đĩa không lưu content type: nơi gọi dùng giá trị đã ghi trong DB. */
  async get(key: string): Promise<StoredFile | null> {
    const path = this.pathOf(key);
    try {
      const info = await stat(path);
      return { stream: createReadStream(path), contentType: 'application/octet-stream', contentLength: info.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  private pathOf(key: string): string {
    return join(key.startsWith(PRIVATE_KEY_PREFIX) ? this.privateRoot : this.root, key);
  }
}
