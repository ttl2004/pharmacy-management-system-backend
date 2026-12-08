import type { InteractionSeverity } from './interaction.types';

export type SafetyWarningKind = 'DRUG_DRUG' | 'DUPLICATE_INGREDIENT';

export interface ProductRef {
  productId: string;
  name: string;
}

/** Một cảnh báo của giỏ hàng. `id` cố định theo cặp hoạt chất — dùng để đối chiếu cảnh báo nào đã được duyệt. */
export interface SafetyWarning {
  id: string;
  kind: SafetyWarningKind;
  severity: InteractionSeverity;
  products: ProductRef[];
  ingredients: string[];
  /** Cơ chế (tiếng Anh, DDInter); rỗng nếu không có. */
  description: string;
  /** Cách xử trí (tiếng Anh, DDInter); rỗng nếu không có. */
  management: string;
  /** Mô tả ngắn một dòng, lưu vào đơn khi được duyệt (giữ lại dù dữ liệu tương tác đổi về sau). */
  summary: string;
  /** Chỉ có ở DRUG_DRUG: từng cặp hàng hoá [a, b] thật sự tạo ra tương tác (`products` là hợp của mọi bên đã gộp). */
  productPairs?: [string, string][];
  /** Hàng hoá có ít nhất một cặp "cùng người" (hoặc chưa gán "Mua cho") trong cảnh báo này. */
  activeProductIds: string[];
  /** Mọi cặp đều mua cho người khác nhau: chỉ là nguy cơ, không chặn bán. */
  crossPerson: boolean;
  /** `<id>|<hàng hoá>|<hàng cùng người>` (đã sắp xếp) - duyệt gắn với khoá này, một trong hai tập đổi thì duyệt lại. */
  approvalKey: string;
}

/**
 * Hàng thuốc KHÔNG kiểm tra được đầy đủ:
 * - NOT_IN_INTERACTION_DATA: số đăng ký không có trong dữ liệu tương tác
 * - INCOMPLETE_DATA: còn hoạt chất chưa map được — kết quả có thể thiếu
 * - NO_REGISTRATION_NUMBER: thuốc trong danh mục không có số đăng ký
 */
export type UncheckedReason = 'NOT_IN_INTERACTION_DATA' | 'INCOMPLETE_DATA' | 'NO_REGISTRATION_NUMBER';

export interface UncheckedProduct extends ProductRef {
  reason: UncheckedReason;
}

export interface SafetyCheckResult {
  /** Nặng trước. */
  warnings: SafetyWarning[];
  /** Có cảnh báo mức nghiêm trọng → phải có dược sĩ duyệt mới thu tiền được. */
  hasMajor: boolean;
  majorWarningIds: string[];
  unchecked: UncheckedProduct[];
  checkedAt: string;
}

/** Một cặp đã được duyệt; các cặp trong một đơn có thể do người khác nhau duyệt. */
export interface StoredApprovedPair {
  approvalKey: string;
  /** Hàng hoá tạo ra cặp. */
  productIds: string[];
  warningId: string;
  summary: string;
  reason: string;
  byUserId: string;
  byUserName: string;
  at: string;
}

/** Bản duyệt lưu vào cột `orders.interactionOverride`. */
export interface StoredInteractionApproval {
  items: StoredApprovedPair[];
  reason: string;
  /** Cảnh báo nghiêm trọng đã được duyệt (rỗng khi duyệt thủ công lúc không tra được dữ liệu). */
  warningIds: string[];
  warningSummaries: string[];
  /** true = không tra được dữ liệu tương tác (1611), dược sĩ xác nhận đã kiểm tra thủ công. */
  manual: boolean;
  /** Dược sĩ duyệt. */
  byUserId: string;
  byUserName: string;
  /** Nhân viên lập đơn xin duyệt. */
  requestedBy: string;
  at: string;
}
