import { AdjustmentType, DqgSubmissionStatus, StockMovementType, StockRefType } from '@prisma/client';
import type { DqgLineReason } from '../../../feature-dqg/dqg-line.rule';
import type { StockLedgerType } from './ledger-type';

/** Trạng thái liên thông của một phiếu sổ kho (hiện tại, theo kết quả mới nhất của từng lượt gửi). */
export type LedgerDqgStatus =
  'SENT' | 'SENDING' | 'PENDING' | 'ERROR' | 'OUT_OF_SCOPE' | 'BEFORE_CONNECTION' | 'DISCONNECTED';

export interface LedgerDqgSummary {
  status: LedgerDqgStatus;
  /** Số lượt đã gửi thành công (COMPLETED). */
  sent: number;
  /** Số lượt phải gửi (không tính lượt SKIPPED). */
  total: number;
}

export interface LedgerDqgSubmission {
  status: DqgSubmissionStatus;
  dirty: boolean;
}

const ERROR_STATUSES: readonly DqgSubmissionStatus[] = ['REJECTED', 'ERROR', 'FAILED'];
const IN_FLIGHT_STATUSES: readonly DqgSubmissionStatus[] = ['SENDING', 'ACCEPTED'];

/** Trạng thái của một lượt gửi (slot) riêng lẻ — cùng quy tắc với `summarizeLedgerDqg` nhưng cho đúng một lượt. */
export type LedgerDqgSlotStatus = 'SENT' | 'SENDING' | 'PENDING' | 'ERROR' | 'DISCONNECTED';

/** SKIPPED → null (lượt bị bỏ); chi nhánh đã ngắt kết nối mà lượt chưa xong (PENDING/SENDING) → DISCONNECTED. */
export function slotStatusOf(sub: LedgerDqgSubmission, disconnected: boolean): LedgerDqgSlotStatus | null {
  if (sub.status === 'SKIPPED') return null;
  let status: LedgerDqgSlotStatus = 'SENT';
  if (ERROR_STATUSES.includes(sub.status)) status = 'ERROR';
  else if (IN_FLIGHT_STATUSES.includes(sub.status)) status = 'SENDING';
  else if (sub.status === 'PENDING' || sub.dirty) status = 'PENDING';
  if (disconnected && (status === 'PENDING' || status === 'SENDING')) return 'DISCONNECTED';
  return status;
}

/**
 * Gộp các lượt gửi của một phiếu: Lỗi > Đang gửi (SENDING, hoặc ACCEPTED = CSDL đã nhận, chờ kết quả) > Chưa gửi
 * (PENDING hoặc `dirty` = chứng từ đổi, sẽ gửi lại) > Đã gửi. Mọi lượt SKIPPED → Ngoài phạm vi; không có lượt nào → null.
 */
export function summarizeLedgerDqg(subs: readonly LedgerDqgSubmission[]): LedgerDqgSummary | null {
  if (!subs.length) return null;
  const active = subs.filter((s) => s.status !== 'SKIPPED');
  if (!active.length) return { status: 'OUT_OF_SCOPE', sent: 0, total: 0 };
  const sent = active.filter((s) => s.status === 'COMPLETED').length;
  let status: LedgerDqgStatus = 'SENT';
  if (active.some((s) => ERROR_STATUSES.includes(s.status))) status = 'ERROR';
  else if (active.some((s) => IN_FLIGHT_STATUSES.includes(s.status))) status = 'SENDING';
  else if (active.some((s) => s.status === 'PENDING' || s.dirty)) status = 'PENDING';
  return { status, sent, total: active.length };
}

/**
 * Các `slot` của `DqgSubmission` thuộc một nhóm sổ kho (slot do `DqgPayloadBuilder` đặt). Chuyển kho: chi nhánh gửi
 * có phiếu `OUT` (cả khi nhận hoàn hàng do huỷ), chi nhánh nhận có phiếu `IN`; hao hụt `SHORT`. Xuất dùng nội bộ tách
 * `IN`/`OUT` theo dấu dòng phiếu.
 */
export function dqgSlotsOfGroup(refType: StockRefType, type: StockLedgerType): string[] {
  switch (refType) {
    case 'GOODS_RECEIPT':
      return type === 'IMPORT' ? ['IMPORT'] : [];
    case 'ORDER':
      if (type === 'SALE') return ['SALE'];
      return type === 'RETURN_IN' ? ['RETURN'] : [];
    case 'STOCK_TRANSFER':
      if (type === 'TRANSFER_OUT') return ['OUT'];
      if (type === 'TRANSFER_IN') return ['IN', 'OUT'];
      return type === 'DISPOSE' ? ['SHORT'] : [];
    case 'STOCK_ADJUSTMENT':
      if (type === 'STOCK_TAKE') return ['TAKE'];
      if (type === 'INTERNAL_USE') return ['IN', 'OUT'];
      if (type === 'DISPOSE') return ['DISPOSE'];
      return type === 'RETURN_OUT' ? ['RETURN_OUT'] : [];
    case 'OPENING_STOCK':
      return type === 'IMPORT' ? ['PRODUCT_OPEN'] : [];
  }
}

export interface LedgerDqgSubmissionRow extends LedgerDqgSubmission {
  branchId: string;
  refType: StockRefType | null;
  refId: string | null;
  slot: string;
}

/** Gán submission cho từng nhóm theo (chi nhánh, loại chứng từ, mã chứng từ, slot của loại) rồi suy ra trạng thái. Khoá map = khoá nhóm. */
export function dqgSummaryByGroup(
  groups: readonly {
    key: string;
    branchId: string;
    refType: StockRefType;
    refId: string;
    type: StockLedgerType;
    at: Date;
  }[],
  submissions: readonly LedgerDqgSubmissionRow[],
  connections: ReadonlyMap<string, LedgerDqgConnectionState>,
): Map<string, LedgerDqgSummary | null> {
  const byDoc = new Map<string, LedgerDqgSubmissionRow[]>();
  for (const sub of submissions) {
    if (!sub.refType || !sub.refId) continue;
    const docKey = `${sub.branchId}|${sub.refType}|${sub.refId}`;
    byDoc.set(docKey, [...(byDoc.get(docKey) ?? []), sub]);
  }
  const result = new Map<string, LedgerDqgSummary | null>();
  for (const group of groups) {
    const slots = dqgSlotsOfGroup(group.refType, group.type);
    const subs = (byDoc.get(`${group.branchId}|${group.refType}|${group.refId}`) ?? []).filter((s) =>
      slots.includes(s.slot),
    );
    result.set(
      group.key,
      ledgerDqgStateOf({
        refType: group.refType,
        type: group.type,
        at: group.at,
        connection: connections.get(group.branchId),
        submissions: subs,
      }),
    );
  }
  return result;
}

/** Thêm hai lý do ngoài 6 lý do của builder mà chi tiết phiếu vẫn phải giải thích. */
export type LedgerDqgLineExtraReason = 'BEFORE_CONNECTION' | 'NET_ZERO' | 'MISSING_COUNT_DATA' | 'NOT_IN_SENT_PAYLOAD';
export type LedgerDqgLineReason = DqgLineReason | LedgerDqgLineExtraReason;

export const LEDGER_DQG_EXTRA_REASON_TEXT: Record<LedgerDqgLineExtraReason, string> = {
  BEFORE_CONNECTION: 'Phát sinh trước khi chi nhánh kết nối CSDL Dược',
  NET_ZERO: 'Các bút toán của lô bù trừ nhau (ròng không dương) nên không có dòng để gửi',
  MISSING_COUNT_DATA: 'Phiếu kiểm cũ thiếu tồn hệ thống/thực đếm',
  NOT_IN_SENT_PAYLOAD: 'Không có trong phiếu đã gửi (dữ liệu lúc gửi)',
};

export interface LedgerDqgConnectionState {
  connectedAt: Date;
  disconnectedAt: Date | null;
}

/**
 * Trạng thái liên thông của một nhóm sổ kho trong danh sách (thống nhất với chi tiết):
 * - chi nhánh chưa từng kết nối, hoặc loại này không có liên thông → null;
 * - đã có lượt gửi → gộp các lượt (`summarizeLedgerDqg`); nếu chi nhánh đã NGẮT kết nối thì lượt chưa xong
 *   (Chưa gửi / Đang gửi) thành DISCONNECTED (lượt đã COMPLETED vẫn SENT, lượt lỗi vẫn ERROR);
 * - chưa có lượt nào: nhóm phát sinh trước lúc kết nối → BEFORE_CONNECTION; đã ngắt kết nối → DISCONNECTED;
 *   đang kết nối (bộ quét còn chờ) → PENDING.
 */
export function ledgerDqgStateOf(input: {
  refType: StockRefType;
  type: StockLedgerType;
  at: Date;
  connection: LedgerDqgConnectionState | undefined;
  submissions: readonly LedgerDqgSubmission[];
}): LedgerDqgSummary | null {
  const { connection } = input;
  if (!connection || !dqgSlotsOfGroup(input.refType, input.type).length) return null;
  if (input.submissions.length) {
    const summary = summarizeLedgerDqg(input.submissions)!;
    if (connection.disconnectedAt && (summary.status === 'PENDING' || summary.status === 'SENDING')) {
      return { ...summary, status: 'DISCONNECTED' };
    }
    return summary;
  }
  if (input.at < connection.connectedAt) return { status: 'BEFORE_CONNECTION', sent: 0, total: 0 };
  if (connection.disconnectedAt) return { status: 'DISCONNECTED', sent: 0, total: 0 };
  return { status: 'PENDING', sent: 0, total: 1 };
}

/**
 * Slot của một bút toán theo ĐÚNG cách `DqgPayloadBuilder.loadContext` xếp vào phiếu con. `transferFromBranchId`: chi
 * nhánh gửi của phiếu chuyển (nhận hàng ở chi nhánh gửi = hoàn hàng do huỷ → slot OUT). `signOfBatch`: dấu dòng phiếu
 * của lô (xuất dùng nội bộ: hướng theo dòng phiếu, không theo từng bút toán).
 */
export function slotOfMovement(input: {
  refType: StockRefType;
  type: StockMovementType;
  branchId: string;
  quantity: number;
  transferFromBranchId?: string | null;
  adjustmentType?: AdjustmentType | null;
  itemQuantity?: number | null;
}): string | null {
  const { refType, type } = input;
  switch (refType) {
    case 'GOODS_RECEIPT':
      return type === 'IMPORT' ? 'IMPORT' : null;
    case 'ORDER':
      if (type === 'SALE') return 'SALE';
      return type === 'RETURN_IN' ? 'RETURN' : null;
    case 'STOCK_TRANSFER':
      if (type === 'TRANSFER_OUT') return 'OUT';
      if (type === 'TRANSFER_IN') return input.branchId === input.transferFromBranchId ? 'OUT' : 'IN';
      return type === 'DISPOSE' ? 'SHORT' : null;
    case 'STOCK_ADJUSTMENT':
      switch (input.adjustmentType) {
        case 'DISPOSE':
          return 'DISPOSE';
        case 'RETURN_TO_SUPPLIER':
          return 'RETURN_OUT';
        case 'OTHER':
          return (input.itemQuantity ?? input.quantity) < 0 ? 'OUT' : 'IN';
        default:
          // STOCK_TAKE (và ADJUST mồ côi không tìm thấy phiếu: coi là kiểm kho như loại hiển thị)
          return 'TAKE';
      }
    case 'OPENING_STOCK':
      return type === 'IMPORT' ? 'PRODUCT_OPEN' : null;
  }
}
