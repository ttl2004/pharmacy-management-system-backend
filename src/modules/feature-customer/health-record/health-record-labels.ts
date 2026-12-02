import { DEFAULT_FOR_WHOM } from './health-record.constants';
import type { ForWhomUsage } from './repositories/health-record.repository';

/**
 * Gộp nhãn từ bệnh sử và dòng đơn: "Bản thân" luôn đứng đầu, các nhãn còn lại xếp theo lần dùng gần nhất, không
 * trùng nhau khi so không phân biệt hoa thường (giữ cách viết của lần dùng gần nhất).
 */
export function mergeForWhomLabels(...sources: ForWhomUsage[][]): string[] {
  const key = (label: string) => label.trim().toLocaleLowerCase('vi');
  const seen = new Set<string>([key(DEFAULT_FOR_WHOM)]);
  const result = [DEFAULT_FOR_WHOM];
  const all = sources.flat().sort((a, b) => b.lastUsedAt.getTime() - a.lastUsedAt.getTime());
  for (const { label } of all) {
    const trimmed = label.trim();
    if (!trimmed || seen.has(key(trimmed))) continue;
    seen.add(key(trimmed));
    result.push(trimmed);
  }
  return result;
}
