import { z } from 'zod';
import type { SummaryRefInfo } from './health-summary-input';

/** Một ý trong bản tóm tắt; `refs` là mã như 'R1' (bản bệnh sử) hoặc 'P3' (dòng đơn). */
export type SummaryItem = { text: string; refs: string[] };
export type SummaryCategory = 'conditions' | 'symptoms' | 'allergies' | 'chronic' | 'medications';
export type SummarySubject = { label: string; aliases: string[] } & Record<SummaryCategory, SummaryItem[]>;
export type HealthSummary = { subjects: SummarySubject[] };

/** Như `HealthSummary` nhưng mỗi ref đã đổi thành nguồn thật: đây là dạng lưu cache và trả về FE. */
export type SummarySource = SummaryRefInfo;
export type SummaryItemWithSources = { text: string; sources: SummarySource[] };
export type SummarySubjectWithSources = { label: string; aliases: string[] } & Record<
  SummaryCategory,
  SummaryItemWithSources[]
>;
export type HealthSummaryWithSources = { subjects: SummarySubjectWithSources[] };

const CATEGORIES: SummaryCategory[] = ['conditions', 'symptoms', 'allergies', 'chronic', 'medications'];

// Trần độ dài chống đầu ra bất thường: vượt thì cắt, không từ chối.
const MAX_SUBJECTS = 20;
const MAX_LABEL = 100;
const MAX_ALIASES = 10;
const MAX_ITEMS_PER_CATEGORY = 30;
const MAX_ITEM_TEXT = 500;
const MAX_REFS_PER_ITEM = 10;

// Kiểm kiểu nghiêm ngặt (sai kiểu = hỏng cả bản); thiếu/null ở mảng thì coi là rỗng vì LLM hay bỏ mảng rỗng.
const list = <T extends z.ZodType>(schema: T) =>
  z
    .array(schema)
    .nullish()
    .transform((v) => v ?? []);
const itemSchema = z.object({ text: z.string(), refs: list(z.string()) });
const subjectSchema = z.object({
  label: z.string(),
  aliases: list(z.string()),
  conditions: list(itemSchema),
  symptoms: list(itemSchema),
  allergies: list(itemSchema),
  chronic: list(itemSchema),
  medications: list(itemSchema),
});
const summarySchema = z.object({ subjects: z.array(subjectSchema) });

const clean = (s: string, max: number) => s.trim().slice(0, max);

/**
 * Kiểm đầu ra của LLM (kiểu `unknown`) rồi làm sạch: bỏ ý không có ref hợp lệ (ref phải nằm trong `refIndex`, chống
 * AI bịa nguồn), cắt độ dài, bỏ đối tượng rỗng. Trả `null` khi sai cấu trúc hoặc không còn đối tượng nào.
 */
export function parseSummary(raw: unknown, refIndex: Map<string, SummaryRefInfo>): HealthSummary | null {
  const parsed = summarySchema.safeParse(raw);
  if (!parsed.success) return null;

  const subjects: SummarySubject[] = [];
  for (const s of parsed.data.subjects.slice(0, MAX_SUBJECTS)) {
    const label = clean(s.label, MAX_LABEL);
    if (!label) continue;
    const aliases = [...new Set(s.aliases.map((a) => clean(a, MAX_LABEL)).filter(Boolean))].slice(0, MAX_ALIASES);
    const subject = { label, aliases } as SummarySubject;
    let total = 0;
    for (const cat of CATEGORIES) {
      subject[cat] = s[cat].flatMap((item) => {
        const text = clean(item.text, MAX_ITEM_TEXT);
        const refs = [...new Set(item.refs.map((r) => r.trim()).filter((r) => refIndex.has(r)))].slice(
          0,
          MAX_REFS_PER_ITEM,
        );
        return text && refs.length ? [{ text, refs }] : [];
      }).slice(0, MAX_ITEMS_PER_CATEGORY);
      total += subject[cat].length;
    }
    if (total > 0) subjects.push(subject);
  }
  return subjects.length ? { subjects } : null;
}

/** Đổi mỗi ref thành nguồn thật `{ kind, id, date }`. `parseSummary` đã đảm bảo mọi ref đều có trong `refIndex`. */
export function attachSources(summary: HealthSummary, refIndex: Map<string, SummaryRefInfo>): HealthSummaryWithSources {
  const subjects = summary.subjects.map((s) => {
    const out = { label: s.label, aliases: s.aliases } as SummarySubjectWithSources;
    for (const cat of CATEGORIES) {
      out[cat] = s[cat].map((item) => ({
        text: item.text,
        sources: item.refs.flatMap((r) => {
          const info = refIndex.get(r);
          return info ? [info] : [];
        }),
      }));
    }
    return out;
  });
  return { subjects };
}
