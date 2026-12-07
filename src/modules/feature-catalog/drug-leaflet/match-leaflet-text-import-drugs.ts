import type { Prisma } from '@prisma/client';
import { normalizeLeafletText, type LeafletTextImportRow } from './leaflet-text-import-types';

export type MatchedLeafletTextRow = LeafletTextImportRow & { drugId: string | null; drugCode: string | null };

/**
 * Khớp các dòng chưa có `status` với thuốc theo `registrationNumber` (đúng sau trim, thuốc chưa xóa, mọi status):
 * trùng số trong file thì DUPLICATE_IN_FILE (dòng đầu thắng), 0 thuốc là NOT_FOUND, từ 2 thuốc là AMBIGUOUS (không đoán),
 * text bằng đúng version mới nhất của thuốc là UNCHANGED. Dòng còn `status = null` là dòng sẽ tạo version.
 */
export async function matchLeafletTextImportDrugs(
  db: Prisma.TransactionClient,
  rows: LeafletTextImportRow[],
): Promise<MatchedLeafletTextRow[]> {
  const seen = new Map<string, string>();
  const pending = rows.map((row): MatchedLeafletTextRow => ({ ...row, drugId: null, drugCode: null }));
  for (const row of pending) {
    if (row.status) continue;
    const first = seen.get(row.registrationNumber);
    if (first) {
      row.status = 'DUPLICATE_IN_FILE';
      row.message = `Trùng số đăng ký với ${first}`;
    } else {
      seen.set(row.registrationNumber, row.source);
    }
  }

  const numbers = [...seen.keys()];
  if (!numbers.length) return pending;
  const drugs = await db.drug.findMany({
    where: { registrationNumber: { in: numbers }, isDeleted: false },
    select: { id: true, code: true, registrationNumber: true },
    orderBy: { code: 'asc' },
  });
  const byNumber = new Map<string, { id: string; code: string }[]>();
  for (const drug of drugs) {
    byNumber.set(drug.registrationNumber as string, [...(byNumber.get(drug.registrationNumber as string) ?? []), drug]);
  }

  const matched: MatchedLeafletTextRow[] = [];
  for (const row of pending) {
    if (row.status) continue;
    const found = byNumber.get(row.registrationNumber) ?? [];
    if (found.length === 0) {
      row.status = 'NOT_FOUND';
      row.message = 'Không có thuốc nào khớp số đăng ký';
    } else if (found.length > 1) {
      row.status = 'AMBIGUOUS';
      row.message = `Khớp nhiều thuốc: ${found.map((d) => d.code).join(', ')}`;
    } else {
      row.drugId = found[0].id;
      row.drugCode = found[0].code;
      matched.push(row);
    }
  }

  const latest = await db.drugLeafletVersion.findMany({
    where: { drugId: { in: matched.map((row) => row.drugId as string) }, version: { not: null } },
    select: { drugId: true, approvedText: true },
    orderBy: [{ drugId: 'asc' }, { version: 'desc' }],
    distinct: ['drugId'],
  });
  const latestText = new Map(latest.map((v) => [v.drugId as string, v.approvedText]));
  for (const row of matched) {
    const previous = latestText.get(row.drugId as string);
    if (previous !== undefined && normalizeLeafletText(previous) === row.rawText) {
      row.status = 'UNCHANGED';
      row.message = 'Nội dung không đổi so với version mới nhất';
    }
  }
  return pending;
}
