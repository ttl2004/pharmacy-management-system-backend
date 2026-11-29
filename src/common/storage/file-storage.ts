import { join } from 'node:path';

/** Thư mục lưu tệp tải lên khi chạy bằng đĩa; cũng là nguồn cho script đưa tệp cũ lên kho S3. */
export const UPLOAD_ROOT = join(process.cwd(), 'uploads');

/**
 * Nơi ghi tệp phục vụ ở `/uploads/<key>`: đĩa (mặc định) hoặc kho S3/MinIO khi có `S3_ENDPOINT`.
 * `key` là đường dẫn sau `/uploads/`, vd. `products/<uuid>.png`.
 */
export abstract class FileStorage {
  abstract put(key: string, body: Buffer, contentType: string): Promise<void>;
}
