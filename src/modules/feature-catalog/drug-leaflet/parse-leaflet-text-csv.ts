import { parse } from 'csv-parse/sync';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { LEAFLET_TEXT_MAX_LENGTH } from './dtos/leaflet-review.request';
import { leafletImportRejected } from './leaflet-import-types';
import { normalizeLeafletText, TEXT_IMPORT_MAX_ROWS, type LeafletTextImportRow } from './leaflet-text-import-types';

/** Khóa so sánh tên cột: bỏ dấu, hạ chữ, bỏ ký tự không phải chữ/số (`Số đăng ký` -> `sodangky`). */
export const normalizeHeader = (header: string): string =>
  header
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const REG = 'sodangky';
const RAW = 'rawtext';
const MACHINE = 'machinetext';
const NAME = 'tenthuoc';

/** Giải mã UTF-8 nghiêm ngặt, ném DRUG_LEAFLET_IMPORT_REJECTED khi không phải UTF-8. `TextDecoder` mặc định bỏ BOM. */
export function decodeUtf8Strict(buffer: Uint8Array, what: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw leafletImportRejected(`${what} phải mã hóa UTF-8`);
  }
}

/**
 * Đọc CSV (có dòng tiêu đề): cột `Số đăng ký` và `rawText` bắt buộc, `machineText` và `Tên thuốc` tùy chọn. Ô có thể
 * nhiều dòng trong dấu nháy kép. Dòng rỗng bị bỏ. Dòng thiếu số đăng ký hoặc text rỗng/quá dài là INVALID.
 */
export function parseLeafletTextCsv(buffer: Buffer, filename: string): LeafletTextImportRow[] {
  const text = decodeUtf8Strict(buffer, 'File CSV');
  let records: Record<string, string>[];
  try {
    records = parse(text, {
      columns: (headers: string[]) => {
        const keys = headers.map(normalizeHeader);
        // Kiểm ở tiêu đề (không dựa vào dòng đầu: dòng thiếu ô sẽ không có khóa tương ứng).
        if (!keys.includes(REG) || !keys.includes(RAW)) {
          throw leafletImportRejected('File CSV thiếu cột bắt buộc: Số đăng ký, rawText');
        }
        return keys;
      },
      skip_empty_lines: true,
      // Excel hay xuất các dòng cuối chỉ có dấu phẩy.
      skip_records_with_empty_values: true,
      relax_column_count: true,
      trim: false,
    });
  } catch (error) {
    if (error instanceof ErrorException) throw error;
    throw leafletImportRejected(`File CSV sai cú pháp: ${(error as Error).message}`);
  }
  if (records.length > TEXT_IMPORT_MAX_ROWS) {
    throw leafletImportRejected(`File có ${records.length} dòng, tối đa ${TEXT_IMPORT_MAX_ROWS} dòng mỗi lần nhập`);
  }

  return records.map((record, index): LeafletTextImportRow => {
    const registrationNumber = (record[REG] ?? '').trim();
    const rawText = normalizeLeafletText(record[RAW] ?? '');
    const machine = record[MACHINE] === undefined ? null : normalizeLeafletText(record[MACHINE]);
    const row: LeafletTextImportRow = {
      // Số hàng như Excel hiển thị (hàng 1 là tiêu đề); ô nhiều dòng có thể làm lệch thêm.
      source: `${filename}#dòng ${index + 2}`,
      registrationNumber,
      name: record[NAME]?.trim() || null,
      rawText,
      machineText: machine || null,
      status: null,
      message: null,
    };
    if (!registrationNumber) return { ...row, status: 'INVALID', message: 'Thiếu số đăng ký' };
    if (!rawText) return { ...row, status: 'INVALID', message: 'Nội dung rawText rỗng' };
    if (rawText.length > LEAFLET_TEXT_MAX_LENGTH || (machine?.length ?? 0) > LEAFLET_TEXT_MAX_LENGTH) {
      return { ...row, status: 'INVALID', message: `Nội dung dài hơn ${LEAFLET_TEXT_MAX_LENGTH} ký tự` };
    }
    return row;
  });
}
