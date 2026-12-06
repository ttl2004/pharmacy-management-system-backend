import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import type { LeafletUpload } from './read-leaflet-upload-parts';

export type LeafletImportKind = 'IMAGES' | 'PDF' | 'DOCX';

/** Một mục dự kiến khi nhập hàng loạt: READY có `upload` để tạo bản nháp, FAILED/SKIPPED mang lý do ở `message`. */
export type LeafletImportCandidate = {
  source: string;
  kind: LeafletImportKind | null;
  imageCount: number;
  status: 'READY' | 'FAILED' | 'SKIPPED';
  message: string | null;
  upload: LeafletUpload | null;
};

export function leafletImportRejected(message: string): ErrorException {
  return new ErrorException({ code: ErrorCode.DRUG_LEAFLET_IMPORT_REJECTED, message });
}
