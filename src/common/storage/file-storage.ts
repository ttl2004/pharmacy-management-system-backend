import { join } from 'node:path';
import type { Readable } from 'node:stream';

/** Thư mục lưu tệp tải lên khi chạy bằng đĩa; cũng là nguồn cho script đưa tệp cũ lên kho S3. */
export const UPLOAD_ROOT = join(process.cwd(), 'uploads');
/** Tệp riêng tư khi chạy bằng đĩa: nằm ngoài `UPLOAD_ROOT` (được serve tĩnh công khai). */
export const PRIVATE_UPLOAD_ROOT = join(process.cwd(), 'private-uploads');
/** Key bắt đầu bằng tiền tố này là tệp riêng tư, chỉ đọc qua endpoint có đăng nhập. */
export const PRIVATE_KEY_PREFIX = 'leaflet-files/';

export interface StoredFile {
  stream: Readable;
  contentType: string;
  contentLength?: number;
}

/**
 * Nơi ghi tệp: đĩa (mặc định) hoặc kho S3/MinIO khi có `S3_ENDPOINT`. Tệp công khai phục vụ ở `/uploads/<key>`,
 * vd. `products/<uuid>.png`.
 */
export abstract class FileStorage {
  abstract put(key: string, body: Buffer, contentType: string): Promise<void>;

  /** `null` khi không có tệp. */
  abstract get(key: string): Promise<StoredFile | null>;
}
