import type { Prisma } from '@prisma/client';

/** Trần dữ liệu thô đưa cho AI (mới nhất trước). Không giới hạn thời gian: khách có thể mua ở nơi khác sau đó. */
export const MAX_RECORDS = 200;
export const MAX_PURCHASE_LINES = 300;
/** Số hàng thuốc khác nhau đã mua dùng để kiểm tương tác với giỏ. */
export const MAX_PAST_PRODUCTS = 200;
/** Số dòng đơn quét để gom các hàng khác nhau (mỗi hàng mua lại nhiều lần chiếm nhiều dòng). */
const PAST_SCAN_LINES = 3000;

export interface HealthRecordRow {
  forWhom: string;
  content: string;
  at: Date;
}

export interface PurchaseRow {
  productName: string;
  quantity: number;
  unitName: string;
  forWhom: string | null;
  at: Date;
}

/** Một hàng hoá khách đã từng mua, kèm các nhãn "Mua cho" đã dùng và lần mua gần nhất. */
export interface PastProduct {
  productId: string;
  name: string;
  forWhoms: string[];
  lastBoughtAt: Date;
}

export interface CustomerHealthSources {
  records: HealthRecordRow[];
  purchases: PurchaseRow[];
  pastProducts: PastProduct[];
  recordsCapped: boolean;
  purchasesCapped: boolean;
  pastProductsCapped: boolean;
}

/**
 * Đọc dữ liệu gốc của khách: bệnh sử còn đúng và dòng đơn đã bán xong (mọi chi nhánh, mọi thời điểm).
 * Chỉ chọn cột cần dùng: không lấy tên, SĐT hay giá.
 */
export async function loadCustomerHealthSources(
  tx: Prisma.TransactionClient,
  customerId: string,
): Promise<CustomerHealthSources> {
  const [records, lines] = await Promise.all([
    tx.healthRecord.findMany({
      where: { customerId, invalidatedAt: null },
      select: { forWhom: true, content: true, createdAt: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MAX_RECORDS + 1,
    }),
    tx.orderItem.findMany({
      where: { isDeleted: false, order: { customerId, isDeleted: false, status: 'COMPLETED' } },
      select: {
        productId: true,
        productName: true,
        quantity: true,
        unitName: true,
        forWhom: true,
        product: { select: { isDeleted: true } },
        order: { select: { createdAt: true, completedAt: true } },
      },
      orderBy: [{ order: { createdAt: 'desc' } }, { id: 'asc' }],
      take: PAST_SCAN_LINES,
    }),
  ]);

  const rows = lines.map((line) => ({ ...line, at: line.order.completedAt ?? line.order.createdAt }));

  // Gom theo hàng hoá (mới nhất trước); hàng đã xoá thì không kiểm tương tác được nên bỏ.
  const byProduct = new Map<string, PastProduct>();
  let pastProductsCapped = lines.length === PAST_SCAN_LINES;
  for (const row of rows) {
    if (row.product.isDeleted) continue;
    const label = row.forWhom?.trim();
    const existing = byProduct.get(row.productId);
    if (existing) {
      if (label && !existing.forWhoms.some((x) => x.toLowerCase() === label.toLowerCase())) existing.forWhoms.push(label);
      continue;
    }
    if (byProduct.size >= MAX_PAST_PRODUCTS) {
      pastProductsCapped = true;
      continue;
    }
    byProduct.set(row.productId, {
      productId: row.productId,
      name: row.productName,
      forWhoms: label ? [label] : [],
      lastBoughtAt: row.at,
    });
  }

  return {
    records: records.slice(0, MAX_RECORDS).map((r) => ({ forWhom: r.forWhom, content: r.content, at: r.createdAt })),
    purchases: rows.slice(0, MAX_PURCHASE_LINES).map((r) => ({
      productName: r.productName,
      quantity: r.quantity,
      unitName: r.unitName,
      forWhom: r.forWhom,
      at: r.at,
    })),
    pastProducts: [...byProduct.values()],
    recordsCapped: records.length > MAX_RECORDS,
    purchasesCapped: rows.length > MAX_PURCHASE_LINES,
    pastProductsCapped,
  };
}
