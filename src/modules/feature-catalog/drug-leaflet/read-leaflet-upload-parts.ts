// Nạp type augmentation của @fastify/multipart (isMultipart, files trên FastifyRequest).
// ts-node (script seed) chỉ biên dịch file được import nên không thấy augmentation từ main.ts.
import '@fastify/multipart';
import type { LeafletFileKind } from '@prisma/client';
import type { FastifyRequest } from 'fastify';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import type { OcrUploadLimitsResponse } from '../../feature-system-setting/dtos/ocr-settings.response';
import { BYTES_PER_MIB } from '../../feature-system-setting/ocr-setting-fields';
import { detectLeafletFileType } from './detect-leaflet-file-type';

export type LeafletUploadFile = { buffer: Buffer; filename: string; contentType: string; extension: string };
export type LeafletUpload = { kind: LeafletFileKind; files: LeafletUploadFile[] };

const FILE_FIELD_NAMES = new Set(['files', 'files[]', 'images', 'images[]']);

export function leafletUploadRejected(message: string): ErrorException {
  return new ErrorException({ code: ErrorCode.DRUG_LEAFLET_IMAGE_REJECTED, message });
}

/**
 * Đọc file tờ HDSD từ request multipart: nhiều ảnh, hoặc đúng 1 PDF, hoặc đúng 1 DOCX; giới hạn theo cấu hình hiện tại.
 * Mọi lỗi multipart (quá lớn, quá số file, body hỏng) đổi thành DRUG_LEAFLET_IMAGE_REJECTED thay vì 500.
 */
export async function readLeafletUploadParts(
  request: FastifyRequest,
  { maxImages, maxImageMb, maxDocumentMb }: OcrUploadLimitsResponse,
): Promise<LeafletUpload> {
  if (!request.isMultipart()) throw leafletUploadRejected('Cần gửi file dạng multipart/form-data, trường `files`');

  const files: LeafletUploadFile[] = [];
  let kind: LeafletFileKind | null = null;
  const tooLarge = `File vượt quá giới hạn (ảnh ${maxImageMb} MiB, tài liệu ${maxDocumentMb} MiB)`;
  const limits = { files: maxImages, fileSize: Math.max(maxImageMb, maxDocumentMb) * BYTES_PER_MIB };
  try {
    for await (const part of request.files({ limits })) {
      if (!FILE_FIELD_NAMES.has(part.fieldname)) throw leafletUploadRejected('Chỉ nhận file ở trường `files`');
      // toBuffer ném lỗi khi file vượt `limits.fileSize`; kiểm `truncated` phòng bản không ném.
      const buffer = await part.toBuffer();
      if (part.file.truncated) throw leafletUploadRejected(tooLarge);

      const type = detectLeafletFileType(buffer);
      if (!type) throw leafletUploadRejected('Chỉ nhận ảnh JPEG, PNG, WebP, HEIC hoặc tài liệu PDF, DOCX');
      if (kind && (kind !== 'IMAGES' || type.kind !== 'IMAGES')) {
        throw leafletUploadRejected('Mỗi lần tải chỉ gồm nhiều ảnh, hoặc 1 file PDF, hoặc 1 file DOCX');
      }
      const maxMb = type.kind === 'IMAGES' ? maxImageMb : maxDocumentMb;
      if (buffer.length > maxMb * BYTES_PER_MIB) {
        throw leafletUploadRejected(`${type.kind === 'IMAGES' ? 'Mỗi ảnh' : 'Tài liệu'} tối đa ${maxMb} MiB`);
      }
      kind = type.kind;
      files.push({
        buffer,
        filename: part.filename || `file-${files.length}.${type.extension}`,
        contentType: type.contentType,
        extension: type.extension,
      });
    }
  } catch (error) {
    if (error instanceof ErrorException) throw error;
    const code = (error as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') throw leafletUploadRejected(tooLarge);
    if (code === 'FST_FILES_LIMIT') throw leafletUploadRejected(`Tối đa ${maxImages} ảnh`);
    throw leafletUploadRejected('Không đọc được dữ liệu file tải lên');
  }
  if (!kind) throw leafletUploadRejected('Cần tải ít nhất 1 file');
  return { kind, files };
}
