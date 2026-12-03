import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import type { CartBuyerLine } from './buyer-groups';
import { ApprovalContext, InteractionApprovalService } from './interaction-approval.service';
import { isBlockingWarning, SafetyCheckService } from './safety-check.service';
import { safetyErrors } from './safety.error';
import type { StoredInteractionApproval } from './safety.types';

/** Kết quả kiểm tra đơn trước khi thu tiền. `available = false`: không tra được dữ liệu tương tác (1611). */
export type PayPrecheck =
  | {
      available: true;
      lines: CartBuyerLine[];
      productIds: string[];
      majorKeys: string[];
      majorSummaries: string[];
    }
  | { available: false; lines: CartBuyerLine[]; productIds: string[] };

/**
 * Chốt chặn an toàn của luồng bán hàng — OrderService chỉ gọi qua đây:
 * 1. Lập/sửa đơn: đọc các phiếu duyệt (nếu có) thành nội dung lưu vào đơn.
 * 2. Thu tiền: `precheck` (tra tương tác, NGOÀI transaction) rồi `assertPayAllowed` (trong transaction).
 */
@Injectable()
export class SaleSafetyGate {
  constructor(
    private readonly safety: SafetyCheckService,
    private readonly approvals: InteractionApprovalService,
  ) {}

  /** Giá trị cột `interactionOverride` khi lập/sửa đơn. Không gửi phiếu → null (sửa đơn thì xoá bản duyệt cũ). */
  approvalForOrder(tokens: string[] | undefined, context: ApprovalContext): Prisma.InputJsonValue | null {
    if (!tokens?.length) return null;
    return this.approvals.readTokens(tokens, context) as unknown as Prisma.InputJsonValue | null;
  }

  /** `lines`: dòng của đơn đã lưu — BE tự xét "Mua cho", không tin cờ từ FE. */
  async precheck(lines: CartBuyerLine[]): Promise<PayPrecheck> {
    const productIds = lines.map((line) => line.productId);
    try {
      const result = await this.safety.check(productIds, lines);
      const majors = result.warnings.filter(isBlockingWarning);
      return {
        available: true,
        lines,
        productIds,
        majorKeys: majors.map((w) => w.approvalKey),
        majorSummaries: majors.map((w) => w.summary),
      };
    } catch (error) {
      if (error instanceof ErrorException && error.errorCode === ErrorCode.INTERACTION_SERVICE_UNAVAILABLE) {
        return { available: false, lines, productIds };
      }
      throw error;
    }
  }

  /**
   * Mọi cảnh báo đang chặn phải nằm trong bản duyệt của đơn. Service tắt → chỉ cho thu khi dược sĩ đã xác nhận kiểm tra
   * thủ công hoặc đã duyệt cặp nào đó. Thiếu → 1804.
   */
  assertPayAllowed(precheck: PayPrecheck, stored: unknown): void {
    const approval = toApproval(stored);
    if (!precheck.available) {
      if (!approval?.manual && !approval?.items.length) throw safetyErrors.manualCheckRequired();
      return;
    }
    const approved = new Set(approval?.items.map((item) => item.approvalKey) ?? []);
    const missing = precheck.majorKeys
      .map((key, index) => ({ key, summary: precheck.majorSummaries[index] }))
      .filter((warning) => !approved.has(warning.key));
    if (missing.length) throw safetyErrors.approvalRequired(missing.map((warning) => warning.summary));
  }
}

/** Bản duyệt kiểu cũ (không có `items`) coi như chưa duyệt cặp nào, trừ cờ duyệt thủ công. */
function toApproval(value: unknown): StoredInteractionApproval | null {
  if (!value || typeof value !== 'object') return null;
  const stored = value as StoredInteractionApproval;
  return { ...stored, items: Array.isArray(stored.items) ? stored.items : [] };
}
