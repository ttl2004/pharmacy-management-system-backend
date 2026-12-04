import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { AppModule } from '../app.module';
import { FileStorage, PRIVATE_UPLOAD_ROOT, UPLOAD_ROOT } from '../common/storage/file-storage';
import { S3FileStorage } from '../common/storage/s3-file-storage';

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const SOURCES: ReadonlyArray<readonly [string, string]> = [
  [UPLOAD_ROOT, 'products'],
  [UPLOAD_ROOT, 'leaflets'],
  [PRIVATE_UPLOAD_ROOT, 'leaflet-files'],
];

/** Đường dẫn mọi tệp dưới `dir`; thư mục chưa có thì rỗng. */
async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? listFiles(path) : Promise.resolve([path]);
    }),
  );
  return nested.flat();
}

/**
 * Đưa tệp đang nằm trên đĩa (`uploads/products`, `uploads/leaflets`) lên kho S3, giữ nguyên key nên DB không đổi.
 * Chạy lại được: tệp đã có trên kho thì bỏ qua. Không xoá tệp gốc.
 */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule);
  const logger = new Logger('UploadFilesToStorageScript');

  try {
    const storage = app.get(FileStorage, { strict: false });
    if (!(storage instanceof S3FileStorage)) throw new Error('Chưa đặt S3_ENDPOINT, không có kho để tải lên');

    let uploaded = 0;
    let skipped = 0;
    for (const [root, folder] of SOURCES) {
      for (const path of await listFiles(join(root, folder))) {
        const contentType = CONTENT_TYPES[extname(path).toLowerCase()];
        if (!contentType) continue;
        const key = relative(root, path).split(sep).join('/');
        if (await storage.exists(key)) {
          skipped++;
          continue;
        }
        await storage.put(key, await readFile(path), contentType);
        uploaded++;
      }
    }
    logger.log(`Thư mục ${UPLOAD_ROOT}: đã tải lên ${uploaded} tệp, bỏ qua ${skipped} tệp đã có`);
  } catch (error) {
    logger.error('Tải tệp lên kho thất bại', error);
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}

void bootstrap();
