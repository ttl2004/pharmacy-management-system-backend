import '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import { ErrorException } from 'src/common/exceptions/error.exception';
import type { OcrUploadLimitsResponse } from '../../feature-system-setting/dtos/ocr-settings.response';
import { BYTES_PER_MIB } from '../../feature-system-setting/ocr-setting-fields';
import { detectLeafletFileType } from './detect-leaflet-file-type';
import { leafletImportRejected } from './leaflet-import-types';
import type { LeafletUploadFile } from './read-leaflet-upload-parts';

/** Đầu vào import: đúng 1 ZIP, hoặc nhiều PDF/DOCX. */
export type LeafletImportInput =
  | { type: 'ZIP'; zip: Buffer }
  | { type: 'DOCUMENTS'; files: Array<{ file: LeafletUploadFile; kind: 'PDF' | 'DOCX' }> };

const FILE_FIELD_NAMES = new Set(['files', 'files[]']);

function isZip(buffer: Buffer): boolean {
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
}

/**
 * Đọc file nhập hàng loạt từ request multipart (trường `files`): đúng 1 ZIP, hoặc nhiều PDF/DOCX; giới hạn theo
 * `maxImportMb` (mỗi file và tổng) và `maxImportLeaflets` (số file). Mọi lỗi đổi thành DRUG_LEAFLET_IMPORT_REJECTED.
 */
export async function readLeafletImportParts(
  request: FastifyRequest,
  { maxImportLeaflets, maxImportMb }: OcrUploadLimitsResponse,
): Promise<LeafletImportInput> {
  if (!request.isMultipart()) throw leafletImportRejected('Cần gửi file dạng multipart/form-data, trường `files`');

  const tooLarge = `Tổng dung lượng file vượt giới hạn ${maxImportMb} MiB`;
  const maxBytes = maxImportMb * BYTES_PER_MIB;
  // Giới hạn riêng của request này ghi đè giới hạn chung ở main.ts (files 20, fileSize 5 MiB).
  const limits = { files: maxImportLeaflets, fileSize: maxBytes };
  const zips: Buffer[] = [];
  const documents: Array<{ file: LeafletUploadFile; kind: 'PDF' | 'DOCX' }> = [];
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
        throw leafletImportRejected('Không nhận ảnh lẻ, hãy đặt ảnh vào thư mục trong file ZIP');
      }
      if (type) {
        const filename = part.filename || `file-${documents.length}.${type.extension}`;
        documents.push({
          file: { buffer, filename, contentType: type.contentType, extension: type.extension },
          kind: type.kind as 'PDF' | 'DOCX',
        });
      } else if (isZip(buffer)) {
        zips.push(buffer);
      } else {
        throw leafletImportRejected('Chỉ nhận 1 file ZIP hoặc nhiều file PDF, DOCX');
      }
      if (zips.length && documents.length) {
        throw leafletImportRejected('Không trộn file ZIP với file PDF, DOCX trong cùng một lần nhập');
      }
      if (zips.length > 1) throw leafletImportRejected('Chỉ nhận 1 file ZIP mỗi lần nhập');
    }
  } catch (error) {
    if (error instanceof ErrorException) throw error;
    const code = (error as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') throw leafletImportRejected(tooLarge);
    if (code === 'FST_FILES_LIMIT') throw leafletImportRejected(`Tối đa ${maxImportLeaflets} file mỗi lần nhập`);
    throw leafletImportRejected('Không đọc được dữ liệu file tải lên');
  }
  if (zips.length) return { type: 'ZIP', zip: zips[0] };
  if (!documents.length) throw leafletImportRejected('Cần chọn 1 file ZIP hoặc ít nhất 1 file PDF, DOCX');
  return { type: 'DOCUMENTS', files: documents };
}
