import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { buffer as readStream } from 'node:stream/consumers';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { FileStorage, PRIVATE_KEY_PREFIX, StoredFile } from 'src/common/storage/file-storage';
import { ErrorCode } from 'src/common/types/error-code';
import type { LeafletUploadFile } from './read-leaflet-upload-parts';

/** Một phần tử của cột `files` (bản nháp và version). */
export type StoredLeafletFile = {
  key: string;
  name: string;
  contentType: string;
  size: number;
  /** Bản WebP để hiện trên trình duyệt khi file gốc là HEIC. */
  previewKey?: string;
};

export function toStoredFiles(value: Prisma.JsonValue): StoredLeafletFile[] {
  return Array.isArray(value) ? (value as unknown as StoredLeafletFile[]) : [];
}

export function fileAt(value: Prisma.JsonValue, index: number): StoredLeafletFile {
  const file = toStoredFiles(value)[index];
  if (!file) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'File tờ HDSD không tồn tại' });
  return file;
}

/** File gốc của tờ HDSD trong kho riêng tư `leaflet-files/<draftId>/<index>.<ext>`. */
@Injectable()
export class LeafletFileStore {
  constructor(private readonly storage: FileStorage) {}

  async save(draftId: string, files: LeafletUploadFile[]): Promise<StoredLeafletFile[]> {
    const stored: StoredLeafletFile[] = [];
    for (const [index, file] of files.entries()) {
      const key = `${PRIVATE_KEY_PREFIX}${draftId}/${index}.${file.extension}`;
      await this.storage.put(key, file.buffer, file.contentType);
      stored.push({ key, name: file.filename, contentType: file.contentType, size: file.buffer.length });
    }
    return stored;
  }

  async savePreview(file: StoredLeafletFile, buffer: Buffer): Promise<string> {
    const key = `${file.key.slice(0, file.key.lastIndexOf('.'))}.preview.webp`;
    await this.storage.put(key, buffer, 'image/webp');
    return key;
  }

  /** File để hiện cho người dùng: bản xem nếu có, không thì file gốc. */
  read(file: StoredLeafletFile): Promise<StoredFile> {
    return file.previewKey ? this.readKey(file.previewKey, 'image/webp') : this.readKey(file.key, file.contentType);
  }

  /** Content type và dung lượng lấy từ DB (bản đĩa không lưu content type). */
  private async readKey(key: string, contentType: string): Promise<StoredFile> {
    const found = await this.storage.get(key);
    if (!found) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Thiếu file tờ HDSD trong kho' });
    return { stream: found.stream, contentType, contentLength: found.contentLength };
  }

  /** Đọc lại file gốc để gửi sang OCR. */
  async readUpload(file: StoredLeafletFile): Promise<LeafletUploadFile> {
    const { stream } = await this.readKey(file.key, file.contentType);
    return {
      buffer: await readStream(stream),
      filename: file.name,
      contentType: file.contentType,
      extension: file.key.slice(file.key.lastIndexOf('.') + 1),
    };
  }
}
