import { addDaysToDateOnly } from 'src/common/utils/date-only.util';
import type { OcrVisionQuotaResponse } from '../../feature-system-setting/dtos/ocr-settings.response';

/** Một nhóm dòng `ocr_usages` theo ngày, người, loại và model/engine. */
export interface OcrUsageRow {
  day: string;
  userId: string;
  fullName: string;
  kind: 'OCR' | 'LLM';
  label: string;
  calls: number;
  images: number;
  freeImages: number;
  paidImages: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  estimatedCostUsd: number;
  actualCostUsd: number;
  unpricedCalls: number;
}

interface Spend {
  calls: number;
  images: number;
  freeImages: number;
  paidImages: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  estimatedCostUsd: number;
  actualCostUsd: number;
  unpricedCalls: number;
}

const noSpend = (): Spend => ({
  calls: 0,
  images: 0,
  freeImages: 0,
  paidImages: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  estimatedCostUsd: 0,
  actualCostUsd: 0,
  unpricedCalls: 0,
});

function addSpend(target: Spend, row: OcrUsageRow): void {
  target.calls += row.calls;
  target.images += row.images;
  target.freeImages += row.freeImages;
  target.paidImages += row.paidImages;
  target.inputTokens += row.inputTokens;
  target.outputTokens += row.outputTokens;
  target.costUsd += row.costUsd;
  target.estimatedCostUsd += row.estimatedCostUsd;
  target.actualCostUsd += row.actualCostUsd;
  target.unpricedCalls += row.unpricedCalls;
}

/** Điền đủ mọi ngày trong khoảng, kể cả ngày không có lượt nào. */
function groupByDay(rows: OcrUsageRow[], from: string, to: string) {
  const days = new Map<string, { date: string } & Spend>();
  for (let date = from; date <= to; date = addDaysToDateOnly(date, 1)) days.set(date, { date, ...noSpend() });
  for (const row of rows) {
    const day = days.get(row.day);
    if (day) addSpend(day, row);
  }
  return [...days.values()];
}

function groupByModel(rows: OcrUsageRow[]) {
  const models = new Map<string, { label: string; kind: 'ocr' | 'llm' } & Spend>();
  for (const row of rows) {
    const key = `${row.kind}:${row.label}`;
    const found = models.get(key) ?? {
      label: row.label,
      kind: row.kind === 'OCR' ? ('ocr' as const) : ('llm' as const),
      ...noSpend(),
    };
    addSpend(found, row);
    models.set(key, found);
  }
  return [...models.values()].sort((a, b) => b.costUsd - a.costUsd || b.images - a.images);
}

function groupByUser(rows: OcrUsageRow[]) {
  const users = new Map<string, { userId: string; fullName: string } & Spend>();
  for (const row of rows) {
    const found = users.get(row.userId) ?? { userId: row.userId, fullName: row.fullName, ...noSpend() };
    addSpend(found, row);
    users.set(row.userId, found);
  }
  return [...users.values()].sort((a, b) => b.costUsd - a.costUsd || b.images - a.images);
}

export function buildOcrStats(
  rows: OcrUsageRow[],
  { from, to, userId }: { from: string; to: string; userId?: string },
  visionQuota: OcrVisionQuotaResponse,
) {
  // Danh sách người để lọc lấy trước khi lọc, nếu không chọn một người là mất những người còn lại.
  const everyone = [...new Map(rows.map((row) => [row.userId, { userId: row.userId, fullName: row.fullName }])).values()]
    .sort((a, b) => a.fullName.localeCompare(b.fullName, 'vi'));
  const mine = rows.filter((row) => !userId || row.userId === userId);
  const totals = mine.reduce(
    (sum, row) => {
      addSpend(sum, row);
      if (row.kind === 'OCR') sum.ocrRuns += row.calls;
      else sum.llmCalls += row.calls;
      return sum;
    },
    { ...noSpend(), ocrRuns: 0, llmCalls: 0 },
  );
  // Ảnh Vision tách khỏi OCR local để thẻ tổng không trộn ảnh miễn phí với ảnh không tốn tiền.
  const vision = mine.filter((row) => row.kind === 'OCR' && row.label === 'Google Cloud Vision');
  const visionImages = vision.reduce((sum, row) => sum + row.images, 0);
  const visionFreeImages = vision.reduce((sum, row) => sum + row.freeImages, 0);
  const visionPaidImages = vision.reduce((sum, row) => sum + row.paidImages, 0);

  return {
    from,
    to,
    totals: { ...totals, visionImages, visionFreeImages, visionPaidImages },
    daily: groupByDay(mine, from, to),
    byModel: groupByModel(mine),
    byUser: groupByUser(mine),
    users: everyone,
    visionQuota,
  };
}
