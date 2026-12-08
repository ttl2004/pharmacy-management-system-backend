import type { InteractionSeverity } from '../../../feature-safety/interaction.types';
import type { SafetyWarning } from '../../../feature-safety/safety.types';
import { toVnDate } from '../../../feature-customer/health-summary/health-summary-input';
import type { PastProduct } from './customer-health-sources';

export interface CartLineInput {
  productId: string;
  forWhom?: string;
}

/** Cặp tương tác giữa một thuốc trong giỏ và một thuốc khách đã từng mua. */
export interface CartPastInteraction {
  severity: InteractionSeverity;
  ingredients: string[];
  /** Cơ chế và cách xử trí: tiếng Anh, từ dữ liệu DDInter. */
  description: string;
  management: string;
  cartProducts: { name: string; forWhoms: string[] }[];
  pastProducts: { name: string; forWhoms: string[]; lastBoughtAt: string }[];
  /** `match`: có nhãn "Mua cho" chung giữa dòng giỏ và dòng đã mua. Còn lại là `unclear` (không loại bỏ). */
  samePerson: 'match' | 'unclear';
}

const norm = (label: string) => label.trim().toLowerCase();

/**
 * Từ kết quả `SafetyCheckService.check(giỏ + đã mua)` chỉ giữ cặp TƯƠNG TÁC có một bên trong giỏ và một bên là thuốc
 * đã mua (không có trong giỏ). Bỏ qua cặp giỏ - giỏ (POS đã kiểm) và mọi cảnh báo trùng hoạt chất / trùng thuốc:
 * mua lại thuốc cũ là chuyện thường, không báo (quyết định của chủ dự án).
 */
export function pickCartPastInteractions(
  warnings: SafetyWarning[],
  cart: CartLineInput[],
  past: PastProduct[],
): CartPastInteraction[] {
  const cartLabels = new Map<string, string[]>();
  for (const line of cart) {
    const list = cartLabels.get(line.productId) ?? [];
    if (line.forWhom?.trim()) list.push(line.forWhom.trim());
    cartLabels.set(line.productId, list);
  }
  const pastById = new Map(past.map((p) => [p.productId, p]));

  return warnings.flatMap((warning): CartPastInteraction[] => {
    if (warning.kind !== 'DRUG_DRUG') return [];
    // Xét từng cặp hàng thật sự tạo tương tác: `warning.products` là hợp của mọi bên đã gộp, nên một thuốc đã mua
    // cùng hoạt chất / cùng số đăng ký với thuốc trong giỏ sẽ lọt vào nếu chỉ lọc theo danh sách đó.
    const cartIds = new Set<string>();
    const pastIds = new Set<string>();
    for (const [a, b] of warning.productPairs ?? []) {
      for (const [mine, other] of [[a, b], [b, a]] as const) {
        if (cartLabels.has(mine) && !cartLabels.has(other) && pastById.has(other)) {
          cartIds.add(mine);
          pastIds.add(other);
        }
      }
    }
    const cartProducts = warning.products.filter((p) => cartIds.has(p.productId));
    const pastProducts = warning.products.filter((p) => pastIds.has(p.productId));
    if (!cartProducts.length || !pastProducts.length) return [];

    const cartSet = new Set(cartProducts.flatMap((p) => cartLabels.get(p.productId) ?? []).map(norm));
    const pastSet = pastProducts.flatMap((p) => pastById.get(p.productId)?.forWhoms ?? []).map(norm);
    return [
      {
        severity: warning.severity,
        ingredients: warning.ingredients,
        description: warning.description,
        management: warning.management,
        cartProducts: cartProducts.map((p) => ({ name: p.name, forWhoms: cartLabels.get(p.productId) ?? [] })),
        pastProducts: pastProducts.map((p) => {
          const info = pastById.get(p.productId)!;
          return { name: p.name, forWhoms: info.forWhoms, lastBoughtAt: toVnDate(info.lastBoughtAt) };
        }),
        samePerson: pastSet.some((label) => cartSet.has(label)) ? 'match' : 'unclear',
      },
    ];
  });
}
