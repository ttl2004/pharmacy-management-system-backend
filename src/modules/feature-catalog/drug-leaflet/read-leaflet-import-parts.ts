import '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import { ErrorException } from 'src/common/exceptions/error.exception';
import type { OcrUploadLimitsResponse } from '../../feature-system-setting/dtos/ocr-settings.response';
import { BYTES_PER_MIB } from '../../feature-system-setting/ocr-setting-fields';
import { detectLeafletFileType } from './detect-leaflet-file-type';
import { leafletImportRejected } from './leaflet-import-types';
import type { LeafletUploadFile } from './read-leaflet-upload-parts';

/** Một file của request import, giữ đúng thứ tự gửi: ZIP (kèm tên để báo lỗi/tiền tố source) hoặc PDF/DOCX lẻ. */
export type LeafletImportEntry =
  { type: 'ZIP'; filename: string; zip: Buffer } | { type: 'DOCUMENT'; file: LeafletUploadFile; kind: 'PDF' | 'DOCX' };

const FILE_FIELD_NAMES = new Set(['files', 'files[]']);

function isZip(buffer: Buffer): boolean {
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
}

/**
 * Đọc file nhập hàng loạt từ request multipart (trường `files`): nhiều ZIP và/hoặc PDF/DOCX trộn lẫn; giới hạn theo
 * `maxImportMb` (mỗi file và tổng) và `maxImportLeaflets` (số part). Mọi lỗi đổi thành DRUG_LEAFLET_IMPORT_REJECTED.
 */
export async function readLeafletImportParts(
  request: FastifyRequest,
  { maxImportLeaflets, maxImportMb }: OcrUploadLimitsResponse,
): Promise<LeafletImportEntry[]> {
  if (!request.isMultipart()) throw leafletImportRejected('Cần gửi file dạng multipart/form-data, trường `files`');

  const tooLarge = `Tổng dung lượng file vượt giới hạn ${maxImportMb} MiB`;
  const maxBytes = maxImportMb * BYTES_PER_MIB;
  // Giới hạn riêng của request này ghi đè giới hạn chung ở main.ts (files 20, fileSize 5 MiB).
  const limits = { files: maxImportLeaflets, fileSize: maxBytes };
  const entries: LeafletImportEntry[] = [];
  let total = 0;
  try {
    for await (const part of request.files({ limits })) {
      if (!FILE_FIELD_NAMES.has(part.fieldname)) throw leafletImportRejected('Chỉ nhận file ở trường `files`');
      const buffer = await part.toBuffer();
      if (part.file.truncated) throw leafletImportRejected(tooLarge);
      total += buffer.length;
      if (total > maxBytes) throw leafletImportRejected(tooLarge);

      const type = detectLeafletFileType(buffer);
      if (type?.kind === 'IMAGES') {
        throw leafletImportRejected(
          'Không nhận ảnh lẻ, ảnh phải được đóng gói trong file ZIP (mỗi thư mục là 1 thuốc)',
        );
      }
      if (type) {
        const filename = part.filename || `file-${entries.length}.${type.extension}`;
        entries.push({
          type: 'DOCUMENT',
          file: { buffer, filename, contentType: type.contentType, extension: type.extension },
          kind: type.kind as 'PDF' | 'DOCX',
        });
      } else if (isZip(buffer)) {
        entries.push({ type: 'ZIP', filename: part.filename || `file-${entries.length}.zip`, zip: buffer });
      } else {
        throw leafletImportRejected('Chỉ nhận file ZIP, PDF hoặc DOCX (ảnh phải đóng gói trong file ZIP)');
      }
    }
  } catch (error) {
    if (error instanceof ErrorException) throw error;
    const code = (error as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') throw leafletImportRejected(tooLarge);
    if (code === 'FST_FILES_LIMIT')
      throw leafletImportRejected(`Tối đa ${maxImportLeaflets} file (ZIP, PDF, DOCX) mỗi lần nhập`);
    throw leafletImportRejected('Không đọc được dữ liệu file tải lên');
  }
  if (!entries.length) throw leafletImportRejected('Cần chọn ít nhất 1 file ZIP, PDF hoặc DOCX');
  return entries;
}
