import { unzipSync } from 'fflate';
import { BYTES_PER_MIB } from '../../feature-system-setting/ocr-setting-fields';
import { detectLeafletFileType } from './detect-leaflet-file-type';
import { leafletImportRejected, type LeafletImportCandidate } from './leaflet-import-types';
import type { LeafletUploadFile } from './read-leaflet-upload-parts';

/** Chốt an toàn cố định (không cấu hình): tổng dung lượng sau giải nén và số entry trong ZIP. */
export const ZIP_MAX_TOTAL_BYTES = 300 * BYTES_PER_MIB;
export const ZIP_MAX_ENTRIES = 1000;

export type LeafletSplitLimits = { maxImages: number; maxImageMb: number; maxDocumentMb: number };

const JUNK_NAMES = new Set(['thumbs.db', 'desktop.ini']);
const ROOT_IMAGES_SOURCE = '(thư mục gốc của ZIP)';

const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

function isJunk(segments: string[]): boolean {
  const base = segments[segments.length - 1];
  return segments.includes('__MACOSX') || base.startsWith('.') || JUNK_NAMES.has(base.toLowerCase());
}

/** Mục cho 1 file PDF/DOCX (từ ZIP hoặc chọn trực tiếp): vượt `maxDocumentMb` thì FAILED. */
export function documentCandidate(
  source: string,
  file: LeafletUploadFile,
  kind: 'PDF' | 'DOCX',
  maxDocumentMb: number,
): LeafletImportCandidate {
  if (file.buffer.length > maxDocumentMb * BYTES_PER_MIB) {
    return {
      source,
      kind,
      imageCount: 0,
      status: 'FAILED',
      message: `Tài liệu vượt ${maxDocumentMb} MiB`,
      upload: null,
    };
  }
  return { source, kind, imageCount: 0, status: 'READY', message: null, upload: { kind, files: [file] } };
}

/**
 * Tách ZIP thành các thuốc dự kiến: mỗi PDF/DOCX là 1 thuốc, mỗi thư mục chứa ảnh trực tiếp là 1 thuốc.
 * Loại file xác định theo nội dung byte. ZIP hỏng hoặc vượt chốt an toàn thì ném DRUG_LEAFLET_IMPORT_REJECTED
 * (kiểm `max(size, originalSize)` trong bộ lọc, trước khi giải nén nội dung).
 */
export function splitLeafletZip(
  data: Uint8Array,
  limits: LeafletSplitLimits,
  maxTotalBytes: number = ZIP_MAX_TOTAL_BYTES,
): LeafletImportCandidate[] {
  let entries = 0;
  let totalBytes = 0;
  let extracted: Record<string, Uint8Array>;
  try {
    extracted = unzipSync(data, {
      filter: (info) => {
        entries += 1;
        if (entries > ZIP_MAX_ENTRIES) throw leafletImportRejected(`ZIP có quá ${ZIP_MAX_ENTRIES} mục`);
        const segments = info.name.replace(/\\/g, '/').split('/');
        if (info.name.endsWith('/') || isJunk(segments)) return false;
        // Entry stored: fflate cấp phát theo `size`, còn `originalSize` do người gửi tự khai, nên lấy số lớn hơn.
        totalBytes += Math.max(info.size, info.originalSize);
        if (totalBytes > maxTotalBytes) {
          throw leafletImportRejected(
            `Dung lượng sau giải nén của ZIP vượt ${Math.round(maxTotalBytes / BYTES_PER_MIB)} MiB`,
          );
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof Error && 'errorCode' in error) throw error;
    throw leafletImportRejected('File ZIP bị hỏng hoặc không đọc được');
  }

  const items: LeafletImportCandidate[] = [];
  const imageGroups = new Map<string, LeafletUploadFile[]>();
  for (const [rawName, bytes] of Object.entries(extracted)) {
    const path = rawName.replace(/\\/g, '/');
    const slash = path.lastIndexOf('/');
    const dir = slash < 0 ? '' : path.slice(0, slash);
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const type = detectLeafletFileType(buffer);
    if (!type) {
      items.push({
        source: path,
        kind: null,
        imageCount: 0,
        status: 'SKIPPED',
        message: 'Không phải ảnh, PDF hoặc DOCX',
        upload: null,
      });
      continue;
    }
    const file: LeafletUploadFile = {
      buffer,
      filename: path.slice(slash + 1),
      contentType: type.contentType,
      extension: type.extension,
    };
    if (type.kind === 'IMAGES') {
      imageGroups.set(dir, [...(imageGroups.get(dir) ?? []), file]);
    } else {
      items.push(documentCandidate(path, file, type.kind, limits.maxDocumentMb));
    }
  }

  for (const [dir, files] of imageGroups) {
    if (!dir) {
      items.push({
        source: ROOT_IMAGES_SOURCE,
        kind: 'IMAGES',
        imageCount: files.length,
        status: 'FAILED',
        message: 'Ảnh phải nằm trong thư mục, mỗi thư mục là 1 thuốc',
        upload: null,
      });
      continue;
    }
    files.sort((a, b) => naturalCompare(a.filename, b.filename));
    const base = { source: dir, kind: 'IMAGES' as const, imageCount: files.length };
    if (files.length > limits.maxImages) {
      items.push({
        ...base,
        status: 'FAILED',
        message: `Thư mục có ${files.length} ảnh, tối đa ${limits.maxImages} ảnh`,
        upload: null,
      });
    } else if (files.some((file) => file.buffer.length > limits.maxImageMb * BYTES_PER_MIB)) {
      items.push({ ...base, status: 'FAILED', message: `Có ảnh vượt ${limits.maxImageMb} MiB`, upload: null });
    } else {
      items.push({ ...base, status: 'READY', message: null, upload: { kind: 'IMAGES', files } });
    }
  }
  return items.sort((a, b) => naturalCompare(a.source, b.source));
}
