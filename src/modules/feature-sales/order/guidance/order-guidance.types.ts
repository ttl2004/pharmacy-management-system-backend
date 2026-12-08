import type { InteractionSeverity } from 'src/modules/feature-safety/interaction.types';

/**
 * PHA-101: bản hướng dẫn dùng thuốc in kèm QR trên hoá đơn. Nháp được dựng từ dữ liệu thuốc, nhân viên duyệt
 * (ẩn / sửa chữ / thêm ghi chú) rồi lưu vào `orders.guidanceContent`; trang công khai chỉ đọc đúng bản đã lưu.
 */

/** Một đoạn chữ nhân viên có thể ẩn hoặc sửa. `edited` = chữ khác bản dựng từ dữ liệu thuốc. */
export interface GuidanceText {
  text: string;
  edited: boolean;
  hidden: boolean;
}

/** Tương tác thuốc - thuốc với một thuốc khác CÙNG ĐƠN. `text` là cơ chế (tiếng Anh, DDInter). */
export interface GuidancePairItem extends GuidanceText {
  otherProductName: string;
  level: InteractionSeverity;
  management: string;
}

export interface GuidanceDiseaseItem extends GuidanceText {
  diseaseName: string;
  severity: InteractionSeverity;
}

export interface GuidanceFoodItem extends GuidanceText {
  foodName: string;
  severity: InteractionSeverity;
  management: string;
}

export interface GuidanceItem {
  orderItemId: string;
  /** Bản sao tên lúc bán (`OrderItem.productName`). */
  productName: string;
  hidden: boolean;
  /** false = hàng thường (GOODS) hoặc thuốc không có trong dữ liệu tương tác. */
  hasData: boolean;
  /** Đoạn liều dùng nguyên văn (`Drug.dosage`, lùi về HDSD); null khi không có. */
  dosage: GuidanceText | null;
  pairInteractions: GuidancePairItem[];
  diseaseWarnings: GuidanceDiseaseItem[];
  foodWarnings: GuidanceFoodItem[];
}

export interface GuidanceContent {
  version: 1;
  generatedAt: string;
  items: GuidanceItem[];
  sellerNote: { text: string } | null;
  /** BE gắn cố định lúc lưu; client gửi gì cũng bị ghi đè. */
  disclaimer: string;
}

export const GUIDANCE_DISCLAIMER =
  'Thông tin chỉ mang tính tham khảo, không thay thế lời dặn của dược sĩ hoặc bác sĩ. ' +
  'Nếu có thắc mắc hoặc dấu hiệu bất thường khi dùng thuốc, hãy hỏi dược sĩ hoặc đến cơ sở y tế.';

/** Dòng đơn đưa vào bộ dựng nháp. */
export interface GuidanceSourceItem {
  orderItemId: string;
  productId: string;
  productName: string;
}

/** Phần chữ tối đa mỗi mục / ghi chú - dùng chung cho DTO và bộ dựng. */
export const GUIDANCE_TEXT_MAX = 2000;
export const GUIDANCE_NOTE_MAX = 1000;
