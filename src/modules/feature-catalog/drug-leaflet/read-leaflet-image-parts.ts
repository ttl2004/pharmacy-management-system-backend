// Nạp type augmentation của @fastify/multipart (isMultipart, files trên FastifyRequest).
// ts-node (script seed) chỉ biên dịch file được import nên không thấy augmentation từ main.ts.
import '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import type { OcrUploadLimitsResponse } from '../../feature-system-setting/dtos/ocr-settings.response';
import { BYTES_PER_MIB } from '../../feature-system-setting/ocr-setting-fields';
import type { LeafletImageFile } from './drug-leaflet-draft.service';

const FILE_FIELD_NAMES = new Set(['images', 'images[]']);

function rejected(message: string): ErrorException {
  return new ErrorException({ code: ErrorCode.DRUG_LEAFLET_IMAGE_REJECTED, message });
}

/**
 * Đọc các file ảnh `images` từ request multipart, giới hạn theo cấu hình hiện tại.
 * Mọi lỗi multipart (quá lớn, quá số file, body hỏng) đổi thành DRUG_LEAFLET_IMAGE_REJECTED thay vì 500.
 * Kiểm định dạng ảnh để OCR làm (nó trả lỗi `unsupported_format` -> cùng mã lỗi).
 */
export async function readLeafletImageParts(
  request: FastifyRequest,
  { maxImages, maxImageMb }: OcrUploadLimitsResponse,
): Promise<LeafletImageFile[]> {
  if (!request.isMultipart()) throw rejected('Cần gửi ảnh dạng multipart/form-data, trường `images`');

  const files: LeafletImageFile[] = [];
  const fileSizeMessage = `Mỗi ảnh tối đa ${maxImageMb} MiB`;
  try {
    for await (const part of request.files({ limits: { files: maxImages, fileSize: maxImageMb * BYTES_PER_MIB } })) {
      if (!FILE_FIELD_NAMES.has(part.fieldname)) throw rejected('Chỉ nhận file ở trường `images`');
      // toBuffer ném lỗi khi file vượt `limits.fileSize`; kiểm `truncated` phòng bản không ném.
      const buffer = await part.toBuffer();
      if (part.file.truncated) throw rejected(fileSizeMessage);
      files.push({ buffer, filename: part.filename || `image-${files.length}`, mimetype: part.mimetype });
    }
  } catch (error) {
    if (error instanceof ErrorException) throw error;
    const code = (error as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') throw rejected(fileSizeMessage);
    if (code === 'FST_FILES_LIMIT') throw rejected(`Tối đa ${maxImages} ảnh`);
    throw rejected('Không đọc được dữ liệu ảnh tải lên');
  }
  return files;
}
