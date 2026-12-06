import { unzipSync } from 'fflate';

/** Loại file tờ HDSD nhận biết theo nội dung: content type client gửi không đáng tin (file được phục vụ lại inline). */
export type LeafletFileType = { kind: 'IMAGES' | 'PDF' | 'DOCX'; contentType: string; extension: string };

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1']);

function startsWith(buffer: Buffer, bytes: number[]): boolean {
  return bytes.every((byte, index) => buffer[index] === byte);
}

function ascii(buffer: Buffer, start: number, end: number): string {
  return buffer.subarray(start, end).toString('latin1');
}

/** DOCX là zip có entry tên đúng `word/document.xml` ở gốc (đọc central directory, không giải nén nội dung). */
export function isDocxZip(buffer: Buffer): boolean {
  if (!startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])) return false;
  let found = false;
  try {
    unzipSync(buffer, {
      filter: (info) => {
        if (info.name === 'word/document.xml') found = true;
        return false;
      },
    });
  } catch {
    return false;
  }
  return found;
}

/** `null` khi không phải JPEG, PNG, WebP, HEIC, PDF hay DOCX. OCR service vẫn kiểm lại nội dung. */
export function detectLeafletFileType(buffer: Buffer): LeafletFileType | null {
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return { kind: 'IMAGES', contentType: 'image/jpeg', extension: 'jpg' };
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47])) return { kind: 'IMAGES', contentType: 'image/png', extension: 'png' };
  if (ascii(buffer, 0, 4) === 'RIFF' && ascii(buffer, 8, 12) === 'WEBP') {
    return { kind: 'IMAGES', contentType: 'image/webp', extension: 'webp' };
  }
  if (ascii(buffer, 4, 8) === 'ftyp' && HEIC_BRANDS.has(ascii(buffer, 8, 12))) {
    return { kind: 'IMAGES', contentType: 'image/heic', extension: 'heic' };
  }
  if (ascii(buffer, 0, 5) === '%PDF-') return { kind: 'PDF', contentType: 'application/pdf', extension: 'pdf' };
  if (isDocxZip(buffer)) {
    return { kind: 'DOCX', contentType: DOCX_TYPE, extension: 'docx' };
  }
  return null;
}
