import type { GuidanceContent, GuidanceDiseaseItem, GuidanceFoodItem, GuidancePairItem } from './order-guidance.types';

/** Mục con trên trang khách: bỏ cờ `hidden` (đã lọc), giữ `edited` để hiện nhãn "đã chỉnh". */
type Visible<T extends { hidden: boolean }> = Omit<T, 'hidden'>;

export interface PublicGuidanceItem {
  productName: string;
  hasData: boolean;
  dosage: Visible<{ text: string; edited: boolean; hidden: boolean }> | null;
  pairInteractions: Visible<GuidancePairItem>[];
  diseaseWarnings: Visible<GuidanceDiseaseItem>[];
  foodWarnings: Visible<GuidanceFoodItem>[];
}

/** Những gì khách quét QR được thấy: KHÔNG có giá, tên khách, mã đơn, id nội bộ, chẩn đoán. */
export interface PublicGuidanceView {
  branchName: string;
  soldAt: string | null;
  items: PublicGuidanceItem[];
  sellerNote: string | null;
  disclaimer: string;
}

function visible<T extends { hidden: boolean }>(entries: T[]): Visible<T>[] {
  return entries.filter((entry) => !entry.hidden).map(({ hidden: _hidden, ...rest }) => rest);
}

/** Lọc bản đã duyệt thành bản công khai: bỏ thuốc và mục đã ẩn, bỏ `orderItemId`. */
export function toPublicView(
  content: GuidanceContent,
  extra: { branchName: string; soldAt: Date | null },
): PublicGuidanceView {
  // Thuốc đã ẩn thì tên nó cũng không được lộ qua mục "dùng cùng ..." của thuốc khác (trừ khi còn một dòng trùng tên đang hiện).
  const shownNames = new Set(content.items.filter((item) => !item.hidden).map((item) => item.productName));
  const hiddenNames = new Set(content.items.filter((item) => item.hidden).map((item) => item.productName));
  const concealed = (name: string) => hiddenNames.has(name) && !shownNames.has(name);

  return {
    branchName: extra.branchName,
    soldAt: extra.soldAt ? extra.soldAt.toISOString() : null,
    items: content.items
      .filter((item) => !item.hidden)
      .map((item) => ({
        productName: item.productName,
        hasData: item.hasData,
        dosage: item.dosage && !item.dosage.hidden ? { text: item.dosage.text, edited: item.dosage.edited } : null,
        pairInteractions: visible(item.pairInteractions.filter((e) => !concealed(e.otherProductName))),
        diseaseWarnings: visible(item.diseaseWarnings),
        foodWarnings: visible(item.foodWarnings),
      })),
    sellerNote: content.sellerNote?.text ?? null,
    disclaimer: content.disclaimer,
  };
}
