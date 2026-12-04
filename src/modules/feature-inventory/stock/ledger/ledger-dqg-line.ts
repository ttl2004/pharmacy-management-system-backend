import { checkDqgLine, DQG_LINE_REASON_TEXT, type DqgLineInput } from '../../../feature-dqg/dqg-line.rule';
import { SLOTS } from '../../../feature-dqg/dqg-payload.builder';
import {
  LEDGER_DQG_EXTRA_REASON_TEXT,
  slotStatusOf,
  type LedgerDqgLineReason,
  type LedgerDqgSlotStatus,
} from './ledger-dqg';
import type { LedgerDocSubmission } from './stock-ledger-documents.repository';

/** Một bút toán của chứng từ đã xếp vào slot của builder. `at` null = dòng kiểm kho khớp (không có bút toán). */
export interface LedgerDqgLineInput {
  /** Khoá tuỳ ý của dòng để lấy lại kết quả. */
  key: string;
  batchId: string;
  at: Date | null;
  quantity: number;
  /** Slot của builder (IMPORT, SALE, RETURN, OUT, IN, SHORT, TAKE, DISPOSE, RETURN_OUT, PRODUCT_OPEN). */
  slot: string;
  line: DqgLineInput;
  /** Hạn dùng YYYY-MM-DD (khoá khớp payload đã gửi). */
  expiryDate: string;
  /** Dòng kiểm kho khớp mà phiếu cũ thiếu tồn hệ thống/thực đếm (builder bỏ dòng này). */
  missingCountData?: boolean;
}

export type LedgerDqgLineBasis = 'SENT' | 'SKIPPED' | 'CURRENT';

export interface LedgerDqgLineResult {
  sent: boolean;
  reason: LedgerDqgLineReason | null;
  reasonText: string | null;
  /**
   * SENT = theo phiếu đã gửi (có payload); SKIPPED = lượt gửi bị bỏ qua (phiếu không có dòng hợp lệ để gửi);
   * CURRENT = tính theo dữ liệu hiện tại (chưa gửi).
   */
  basis: LedgerDqgLineBasis;
  /**
   * Trạng thái của CHÍNH lượt gửi (slot) chứa dòng — phiếu nhiều slot có thể mỗi slot một trạng thái. null = dòng không
   * được gửi, lượt SKIPPED hoặc chưa có lượt gửi nhưng không áp dụng.
   */
  slotStatus: LedgerDqgSlotStatus | null;
}

const fail = (reason: LedgerDqgLineReason, basis: LedgerDqgLineBasis): LedgerDqgLineResult => ({
  slotStatus: null,
  sent: false,
  reason,
  reasonText:
    reason === 'BEFORE_CONNECTION' ||
    reason === 'NET_ZERO' ||
    reason === 'MISSING_COUNT_DATA' ||
    reason === 'NOT_IN_SENT_PAYLOAD'
      ? LEDGER_DQG_EXTRA_REASON_TEXT[reason]
      : DQG_LINE_REASON_TEXT[reason],
  basis,
});

/**
 * Kết quả gửi từng dòng, theo ĐÚNG luật của `DqgPayloadBuilder`.
 *
 * Dữ liệu hiện tại (basis CURRENT, lượt gửi chưa có / còn PENDING):
 * - bút toán trước lúc kết nối không được gửi (builder chỉ đọc bút toán từ `connectedAt`);
 * - dòng kiểm kho khớp thiếu tồn hệ thống/thực đếm bị bỏ;
 * - dòng phải qua `checkDqgLine` (7 lý do bỏ dòng);
 * - phiếu thường: số lượng RÒNG theo (slot, lô) theo chiều của slot phải > 0. Ròng tính trên MỌI bút toán cùng slot
 *   (`extraRows` = bút toán của chứng từ nằm ngoài nhóm đang xem, vd chuyển kho huỷ gộp OUT + IN của chi nhánh gửi);
 * - phiếu kiểm kho (slot TAKE): mọi dòng (kể cả khớp) đều gửi; kiểm khớp hoàn toàn không bút toán thì xét theo `confirmedAt`.
 *
 * Phiếu đã gửi (lượt ở slot có payload và không PENDING/SKIPPED): `sent` = dòng có trong `payload.items` (khoá drug_id +
 * batch_no + expiry_date), basis SENT; slot SKIPPED → mọi dòng không gửi, basis SKIPPED. Lý do ưu tiên lấy từ luật hiện tại nếu có.
 * Chi nhánh đã ngắt kết nối (`disconnected`): dòng không có phiếu đã gửi làm cơ sở → null.
 */
export function evaluateLedgerDqgLines(
  connectedAt: Date,
  lines: readonly LedgerDqgLineInput[],
  options: {
    extraRows?: readonly Pick<LedgerDqgLineInput, 'batchId' | 'at' | 'quantity' | 'slot'>[];
    confirmedAt?: Date | null;
    submissions?: ReadonlyMap<string, LedgerDocSubmission>;
    disconnected?: boolean;
  } = {},
): Map<string, LedgerDqgLineResult | null> {
  const eligible = (l: Pick<LedgerDqgLineInput, 'at'>) => l.at !== null && l.at >= connectedAt;
  const anyMovementEligible = lines.some(eligible);
  const directionOf = (slot: string): 1 | -1 => SLOTS[slot]?.direction ?? 1;

  const net = new Map<string, number>();
  for (const row of [...lines, ...(options.extraRows ?? [])]) {
    if (row.slot === 'TAKE' || !eligible(row)) continue;
    const key = `${row.slot}|${row.batchId}`;
    net.set(key, (net.get(key) ?? 0) + directionOf(row.slot) * row.quantity);
  }

  const current = (l: LedgerDqgLineInput): LedgerDqgLineResult | null => {
    const afterConnection =
      l.at !== null
        ? eligible(l)
        : anyMovementEligible || (options.confirmedAt != null && options.confirmedAt >= connectedAt);
    if (!afterConnection) return fail('BEFORE_CONNECTION', 'CURRENT');
    if (l.missingCountData) return fail('MISSING_COUNT_DATA', 'CURRENT');
    const check = checkDqgLine(l.line);
    if (check.reason) return fail(check.reason, 'CURRENT');
    if (l.slot !== 'TAKE' && (net.get(`${l.slot}|${l.batchId}`) ?? 0) <= 0) return fail('NET_ZERO', 'CURRENT');
    return null;
  };

  const result = new Map<string, LedgerDqgLineResult | null>();
  for (const l of lines) {
    const failure = current(l);
    const sub = options.submissions?.get(l.slot);
    const slotStatus = sub ? slotStatusOf(sub, options.disconnected === true) : null;
    const drugCode = l.line.drug?.code;
    if (sub && sub.status !== 'PENDING' && (sub.status === 'SKIPPED' || sub.items !== null)) {
      const inPayload =
        sub.status !== 'SKIPPED' &&
        !!drugCode &&
        (sub.items ?? []).some(
          (item) => item.drugId === drugCode && item.batchNo === l.line.batchNumber && item.expiryDate === l.expiryDate,
        );
      result.set(
        l.key,
        inPayload
          ? { sent: true, reason: null, reasonText: null, basis: 'SENT', slotStatus }
          : fail(failure?.reason ?? 'NOT_IN_SENT_PAYLOAD', sub.status === 'SKIPPED' ? 'SKIPPED' : 'SENT'),
      );
      continue;
    }
    result.set(
      l.key,
      options.disconnected
        ? null
        : (failure ?? {
            sent: true,
            reason: null,
            reasonText: null,
            basis: 'CURRENT',
            slotStatus: slotStatus ?? 'PENDING',
          }),
    );
  }
  return result;
}
