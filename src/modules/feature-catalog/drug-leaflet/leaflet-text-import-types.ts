import { ApiProperty } from '@nestjs/swagger';
import { BYTES_PER_MIB } from '../../feature-system-setting/ocr-setting-fields';
import { withoutNul } from './leaflet-ocr-sync.service';

/** Giới hạn cố định của lần nhập text hàng loạt (không dùng `maxImportLeaflets` vì đó là giới hạn chờ OCR). */
export const TEXT_IMPORT_MAX_BYTES = 50 * BYTES_PER_MIB;
export const TEXT_IMPORT_MAX_ROWS = 1000;
export const TEXT_IMPORT_BATCH_SIZE = 50;

export const LEAFLET_TEXT_IMPORT_STATUSES = [
  'CREATED',
  'UNCHANGED',
  'NOT_FOUND',
  'AMBIGUOUS',
  'INVALID',
  'DUPLICATE_IN_FILE',
  'SKIPPED',
  'FAILED',
] as const;
export type LeafletTextImportStatus = (typeof LEAFLET_TEXT_IMPORT_STATUSES)[number];

/** Một dòng CSV hoặc một file .txt đã đọc; `status` đặt sẵn khi lỗi ngay lúc đọc (INVALID/SKIPPED), còn lại null. */
export type LeafletTextImportRow = {
  source: string;
  registrationNumber: string;
  name: string | null;
  rawText: string;
  machineText: string | null;
  status: LeafletTextImportStatus | null;
  message: string | null;
};

/** Bỏ NUL, đưa mọi kiểu xuống dòng về `\n`, trim hai đầu. */
export const normalizeLeafletText = (text: string): string =>
  withoutNul(text).replace(/\r\n?/g, '\n').trim();

export class LeafletTextImportItemResponse {
  @ApiProperty({ description: '`<file>#dòng N` (CSV) hoặc `<zip>/<đường dẫn>.txt` (ZIP)' }) source: string;
  @ApiProperty() registrationNumber: string;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ enum: LEAFLET_TEXT_IMPORT_STATUSES, description: 'Khi dryRun, CREATED nghĩa là "sẽ tạo"' })
  status: LeafletTextImportStatus;
  @ApiProperty({ type: String, nullable: true }) drugId: string | null;
  @ApiProperty({ type: String, nullable: true }) drugCode: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Khi CREATED và không dryRun' }) versionId: string | null;
  @ApiProperty({ type: String, nullable: true }) message: string | null;
}

export class LeafletTextImportResponse {
  @ApiProperty() dryRun: boolean;
  @ApiProperty() total: number;
  @ApiProperty() created: number;
  @ApiProperty() unchanged: number;
  @ApiProperty() notFound: number;
  @ApiProperty() ambiguous: number;
  @ApiProperty() invalid: number;
  @ApiProperty() duplicate: number;
  @ApiProperty() skipped: number;
  @ApiProperty() failed: number;
  @ApiProperty({ type: [LeafletTextImportItemResponse] }) items: LeafletTextImportItemResponse[];
}
