import type { ApprovalTokenPayload } from './approval-token';
import type { StoredApprovedPair, StoredInteractionApproval } from './safety.types';

const MANUAL_SUMMARY = 'Kiểm tra thủ công: không tra được dữ liệu tương tác';

/**
 * Gộp các phiếu đã kiểm chữ ký thành MỘT bản duyệt lưu vào đơn. Cùng một cặp được duyệt hai lần thì phiếu sau thắng.
 * Các trường tổng hợp (`reason`, `byUserName`, `warningIds`...) giữ để màn hoá đơn và nhật ký đọc như trước.
 */
export function mergeApprovals(payloads: ApprovalTokenPayload[], requestedBy: string): StoredInteractionApproval {
  const byKey = new Map<string, StoredApprovedPair>();
  for (const payload of payloads) {
    for (const item of payload.items) {
      byKey.set(item.approvalKey, {
        ...item,
        reason: payload.reason,
        byUserId: payload.approverId,
        byUserName: payload.approverName,
        at: payload.approvedAt,
      });
    }
  }
  const items = [...byKey.values()];
  const manual = payloads.some((payload) => payload.manual);
  return {
    items,
    reason: distinct(payloads.map((p) => p.reason)).join(' | '),
    warningIds: distinct(items.map((item) => item.warningId)),
    warningSummaries: [...items.map((item) => item.summary), ...(manual ? [MANUAL_SUMMARY] : [])],
    manual,
    byUserId: payloads[0].approverId,
    byUserName: distinct(payloads.map((p) => p.approverName)).join(', '),
    requestedBy,
    at: new Date().toISOString(),
  };
}

function distinct(values: string[]): string[] {
  return [...new Set(values)];
}
