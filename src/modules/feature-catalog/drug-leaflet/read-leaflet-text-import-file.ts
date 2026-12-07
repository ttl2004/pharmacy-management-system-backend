import '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { leafletImportRejected } from './leaflet-import-types';
import { TEXT_IMPORT_MAX_BYTES } from './leaflet-text-import-types';

export type LeafletTextImportFile = { filename: string; kind: 'CSV' | 'ZIP'; buffer: Buffer };

const isZip = (buffer: Buffer): boolean =>
  buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;

/**
 * Đọc đúng 1 file (trường `file`) của request nhập text hàng loạt: ZIP nhận theo magic bytes, còn lại coi là CSV.
 * Mọi lỗi đổi thành DRUG_LEAFLET_IMPORT_REJECTED.
 */
export async function readLeafletTextImportFile(request: FastifyRequest): Promise<LeafletTextImportFile> {
  if (!request.isMultipart()) throw leafletImportRejected('Cần gửi file dạng multipart/form-data, trường `file`');
  const tooLarge = `File vượt giới hạn ${TEXT_IMPORT_MAX_BYTES / (1024 * 1024)} MiB`;
  let result: LeafletTextImportFile | null = null;
  try {
    // Giới hạn riêng của request này ghi đè giới hạn chung ở main.ts.
    for await (const part of request.files({ limits: { files: 1, fileSize: TEXT_IMPORT_MAX_BYTES } })) {
      if (part.fieldname !== 'file') throw leafletImportRejected('Chỉ nhận file ở trường `file`');
      const buffer = await part.toBuffer();
      if (part.file.truncated) throw leafletImportRejected(tooLarge);
      const zip = isZip(buffer);
      result = { filename: part.filename || (zip ? 'import.zip' : 'import.csv'), kind: zip ? 'ZIP' : 'CSV', buffer };
    }
  } catch (error) {
    if (error instanceof ErrorException) throw error;
    const code = (error as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') throw leafletImportRejected(tooLarge);
    if (code === 'FST_FILES_LIMIT') throw leafletImportRejected('Chỉ gửi 1 file mỗi lần nhập');
    throw leafletImportRejected('Không đọc được dữ liệu file tải lên');
  }
  if (!result) throw leafletImportRejected('Cần chọn 1 file CSV hoặc ZIP');
  return result;
}
