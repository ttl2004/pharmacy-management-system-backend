import type { SaveOrderGuidanceRequest } from '../dtos/order-guidance.request';
import { GUIDANCE_DISCLAIMER, type GuidanceContent, type GuidanceItem } from './order-guidance.types';

/**
 * Dựng bản LƯU từ dữ liệu client gửi: chỉ giữ trường đã khai báo, tên thuốc lấy từ dòng đơn (không tin client),
 * bỏ dòng không thuộc đơn, `version` / `generatedAt` / `disclaimer` do BE gắn. Trả kèm số mục đã sửa / đã ẩn cho nhật ký.
 */
export function buildStoredContent(
  dto: SaveOrderGuidanceRequest['content'],
  orderItems: { id: string; productName: string }[],
): { content: GuidanceContent; editedCount: number; hiddenCount: number } {
  const nameByItem = new Map(orderItems.map((item) => [item.id, item.productName]));
  let editedCount = 0;
  let hiddenCount = 0;

  const note = <T extends { edited: boolean; hidden: boolean }>(entry: T): T => {
    if (entry.edited) editedCount += 1;
    if (entry.hidden) hiddenCount += 1;
    return entry;
  };

  const items: GuidanceItem[] = [];
  for (const item of dto.items) {
    const productName = nameByItem.get(item.orderItemId);
    if (productName === undefined) continue;
    if (item.hidden) hiddenCount += 1;
    items.push({
      orderItemId: item.orderItemId,
      productName,
      hidden: item.hidden,
      hasData: item.hasData,
      dosage: item.dosage
        ? note({ text: item.dosage.text, edited: item.dosage.edited, hidden: item.dosage.hidden })
        : null,
      pairInteractions: item.pairInteractions.map((e) =>
        note({
          text: e.text,
          edited: e.edited,
          hidden: e.hidden,
          otherProductName: e.otherProductName,
          level: e.level,
          management: e.management,
        }),
      ),
      diseaseWarnings: item.diseaseWarnings.map((e) =>
        note({
          text: e.text,
          edited: e.edited,
          hidden: e.hidden,
          diseaseName: e.diseaseName,
          severity: e.severity,
        }),
      ),
      foodWarnings: item.foodWarnings.map((e) =>
        note({
          text: e.text,
          edited: e.edited,
          hidden: e.hidden,
          foodName: e.foodName,
          severity: e.severity,
          management: e.management,
        }),
      ),
    });
  }

  const sellerText = dto.sellerNote?.text.trim();
  return {
    content: {
      version: 1,
      generatedAt: new Date().toISOString(),
      items,
      sellerNote: sellerText ? { text: sellerText } : null,
      disclaimer: GUIDANCE_DISCLAIMER,
    },
    editedCount,
    hiddenCount,
  };
}
