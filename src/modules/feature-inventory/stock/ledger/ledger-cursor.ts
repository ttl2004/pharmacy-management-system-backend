import { StockRefType } from '@prisma/client';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { StockLedgerType } from './ledger-type';

/** Khoá một nhóm sổ kho: (chi nhánh, loại chứng từ, mã chứng từ, loại hiển thị). */
export interface LedgerGroupKey {
  branchId: string;
  refType: StockRefType;
  refId: string;
  type: StockLedgerType;
}

/** Chuỗi khoá ổn định — cũng là khoá phụ để sắp xếp khi hai nhóm cùng thời điểm (SQL so sánh với COLLATE "C"). */
export const groupKeyOf = (key: LedgerGroupKey): string => `${key.branchId}|${key.refType}|${key.refId}|${key.type}`;

/** Con trỏ "Xem thêm" của sổ kho gom theo phiếu: sau nhóm có (thời gian nhóm, khoá nhóm) này theo thứ tự giảm dần. */
export interface LedgerCursor {
  at: Date;
  key: string;
}

export function encodeLedgerCursor(cursor: LedgerCursor): string {
  return Buffer.from(JSON.stringify({ a: cursor.at.toISOString(), k: cursor.key }), 'utf8').toString('base64url');
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const KEY_PATTERN = new RegExp(`^${UUID}\\|[A-Z_]{1,30}\\|${UUID}\\|[A-Z_]{1,30}$`, 'i');

const invalid = () => new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message: 'cursor không hợp lệ' });

export function decodeLedgerCursor(raw: string): LedgerCursor {
  let parsed: { a?: unknown; k?: unknown };
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { a?: unknown; k?: unknown };
  } catch {
    throw invalid();
  }
  if (typeof parsed?.a !== 'string' || typeof parsed.k !== 'string') throw invalid();
  const at = new Date(parsed.a);
  // Khoá phải đúng khuôn: cursor tự chế với uuid lạ sẽ thành lỗi 500 ở cột uuid thay vì 400.
  if (Number.isNaN(at.getTime()) || !KEY_PATTERN.test(parsed.k)) throw invalid();
  // uuid trong khoá luôn chữ thường (như `uuid::text` của Postgres) để so sánh COLLATE "C" không lệch.
  const [branchId, refType, refId, type] = parsed.k.split('|');
  return { at, key: [branchId.toLowerCase(), refType, refId.toLowerCase(), type].join('|') };
}
