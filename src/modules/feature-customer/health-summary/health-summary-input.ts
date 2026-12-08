import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';

/** Số dòng đơn tối đa và cửa sổ thời gian đưa vào tóm tắt (giữ prompt gọn, chi phí LLM có trần). */
export const SUMMARY_MAX_PURCHASES = 300;
export const SUMMARY_PURCHASE_MONTHS = 24;
/** Trần số bản bệnh sử đưa vào prompt (lấy bản mới nhất); hash vẫn tính trên mọi bản. */
export const SUMMARY_MAX_RECORDS = 200;

/** Phần dữ liệu gửi cho LLM. KHÔNG có tên, SĐT, email, địa chỉ, CCCD, mã khách, tên nhân viên hay giá tiền. */
export type SummaryInput = {
  records: { ref: string; forWhom: string; content: string; date: string; branchCode: string }[];
  purchases: {
    ref: string;
    productName: string;
    quantity: number;
    unitName: string;
    forWhom: string | null;
    date: string;
  }[];
};

/** Nguồn của một mã `ref`: dùng để trả về FE và để loại ý mà AI bịa ref. */
export type SummaryRefInfo = { kind: 'record' | 'purchase'; id: string; date: string };

/** Ngày theo giờ Việt Nam (UTC+7), dạng YYYY-MM-DD. */
export const toVnDate = (d: Date): string => new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

/**
 * Gom dữ liệu nguồn của khách (mọi chi nhánh) và tính `sourceHash`.
 * - Bệnh sử: chỉ bản chưa bị đánh dấu "không còn đúng" vào prompt; hash lại gồm id + `invalidatedAt` của MỌI bản
 *   để đánh dấu một bản cũng làm bản tóm tắt cũ hết hiệu lực.
 * - Dòng đơn: đơn COMPLETED trong 24 tháng, mới nhất trước, tối đa 300 dòng; hash gồm id + `createdAt` từng dòng.
 */
export async function buildSummaryInput(tx: Prisma.TransactionClient, customerId: string) {
  const since = new Date();
  since.setMonth(since.getMonth() - SUMMARY_PURCHASE_MONTHS);

  const [allRecords, items] = await Promise.all([
    tx.healthRecord.findMany({
      where: { customerId },
      select: {
        id: true,
        forWhom: true,
        content: true,
        createdAt: true,
        invalidatedAt: true,
        branch: { select: { code: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    tx.orderItem.findMany({
      where: {
        isDeleted: false,
        order: { customerId, isDeleted: false, status: 'COMPLETED', createdAt: { gte: since } },
      },
      select: {
        id: true,
        createdAt: true,
        productName: true,
        quantity: true,
        unitName: true,
        forWhom: true,
        order: { select: { createdAt: true, completedAt: true } },
      },
      orderBy: [{ order: { createdAt: 'desc' } }, { id: 'asc' }],
      take: SUMMARY_MAX_PURCHASES,
    }),
  ]);

  const refIndex = new Map<string, SummaryRefInfo>();
  const valid = allRecords.filter((r) => r.invalidatedAt === null).slice(-SUMMARY_MAX_RECORDS);

  const records = valid.map((r, i) => {
    const ref = `R${i + 1}`;
    const date = toVnDate(r.createdAt);
    refIndex.set(ref, { kind: 'record', id: r.id, date });
    return { ref, forWhom: r.forWhom, content: r.content, date, branchCode: r.branch.code };
  });

  const purchases = items.map((p, i) => {
    const ref = `P${i + 1}`;
    const date = toVnDate(p.order.completedAt ?? p.order.createdAt);
    refIndex.set(ref, { kind: 'purchase', id: p.id, date });
    return {
      ref,
      productName: p.productName,
      quantity: p.quantity,
      unitName: p.unitName,
      forWhom: p.forWhom,
      date,
    };
  });

  const hashParts = [
    ...allRecords.map((r) => `R|${r.id}|${r.invalidatedAt?.toISOString() ?? '-'}`),
    ...items.map((p) => `P|${p.id}|${p.createdAt.toISOString()}`),
  ];
  const sourceHash = createHash('sha256').update(hashParts.join('\n')).digest('hex');

  const input: SummaryInput = { records, purchases };
  return { input, refIndex, sourceHash };
}
