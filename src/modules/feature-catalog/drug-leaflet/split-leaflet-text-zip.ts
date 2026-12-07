import { unzipSync } from 'fflate';
import { LEAFLET_TEXT_MAX_LENGTH } from './dtos/leaflet-review.request';
import { leafletImportRejected } from './leaflet-import-types';
import { normalizeLeafletText, TEXT_IMPORT_MAX_ROWS, type LeafletTextImportRow } from './leaflet-text-import-types';
import { decodeUtf8Strict } from './parse-leaflet-text-csv';
import { createZipBudget, isJunk, ZIP_MAX_ENTRIES } from './split-leaflet-zip';

const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/**
 * Tách ZIP thành các dòng nhập: mỗi file `.txt` là 1 thuốc, số đăng ký là tên file bỏ đuôi (bỏ phần thư mục).
 * File khác `.txt` là SKIPPED. ZIP hỏng, quá lớn sau giải nén hoặc quá nhiều file thì từ chối cả lô.
 */
export function splitLeafletTextZip(buffer: Buffer, zipName: string): LeafletTextImportRow[] {
  const budget = createZipBudget();
  let extracted: Record<string, Uint8Array>;
  try {
    extracted = unzipSync(buffer, {
      filter: (info) => {
        budget.entries += 1;
        if (budget.entries > ZIP_MAX_ENTRIES) throw leafletImportRejected(`ZIP có quá ${ZIP_MAX_ENTRIES} mục`);
        const segments = info.name.replace(/\\/g, '/').split('/');
        if (info.name.endsWith('/') || isJunk(segments)) return false;
        // Entry stored: lấy số lớn hơn giữa `size` và `originalSize` do người gửi tự khai.
        budget.totalBytes += Math.max(info.size, info.originalSize);
        if (budget.totalBytes > budget.maxTotalBytes) {
          throw leafletImportRejected('Dung lượng sau giải nén của ZIP vượt giới hạn');
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof Error && 'errorCode' in error) throw error;
    throw leafletImportRejected('File ZIP bị hỏng hoặc không đọc được');
  }

  const entries = Object.entries(extracted);
  const txtCount = entries.filter(([name]) => name.toLowerCase().endsWith('.txt')).length;
  if (txtCount > TEXT_IMPORT_MAX_ROWS) {
    throw leafletImportRejected(`ZIP có ${txtCount} file .txt, tối đa ${TEXT_IMPORT_MAX_ROWS} file mỗi lần nhập`);
  }

  const rows = entries.map(([rawName, bytes]): LeafletTextImportRow => {
    const path = rawName.replace(/\\/g, '/');
    const base = path.slice(path.lastIndexOf('/') + 1);
    const row: LeafletTextImportRow = {
      source: `${zipName}/${path}`,
      registrationNumber: base.replace(/\.txt$/i, '').trim(),
      name: null,
      rawText: '',
      machineText: null,
      status: null,
      message: null,
    };
    if (!base.toLowerCase().endsWith('.txt')) return { ...row, status: 'SKIPPED', message: 'Chỉ nhận file .txt' };
    let text: string;
    try {
      text = normalizeLeafletText(decodeUtf8Strict(bytes, 'File .txt'));
    } catch {
      return { ...row, status: 'INVALID', message: 'File .txt phải mã hóa UTF-8' };
    }
    if (!row.registrationNumber) return { ...row, status: 'INVALID', message: 'Tên file không có số đăng ký' };
    if (!text) return { ...row, status: 'INVALID', message: 'File .txt rỗng' };
    if (text.length > LEAFLET_TEXT_MAX_LENGTH) {
      return { ...row, status: 'INVALID', message: `Nội dung dài hơn ${LEAFLET_TEXT_MAX_LENGTH} ký tự` };
    }
    return { ...row, rawText: text };
  });
  return rows.sort((a, b) => naturalCompare(a.source, b.source));
}
