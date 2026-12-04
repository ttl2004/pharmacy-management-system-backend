import { distance } from 'fastest-levenshtein';
import { OCR_FIELD_KEYS, OcrFieldKey } from './ocr-field-mapping';

/** Trùng tên trạng thái với `pharmacy-ocr` (text/diff.py). */
export type LeafletFieldEditStatus = 'unchanged' | 'minor' | 'major' | 'filled' | 'cleared';

export type LeafletFieldDiff = {
  fields: Record<OcrFieldKey, { status: LeafletFieldEditStatus; similarity: number }>;
  summary: Record<LeafletFieldEditStatus, number>;
};

const normalize = (text: string | undefined) => (text ?? '').split(/\s+/).filter(Boolean).join(' ');

/** Field máy không trích được mà vẫn giữ nguyên giá trị thuốc đang có: người dùng không tự điền. */
const isKept = (proposed: string, chosen: string, existing: string | undefined) =>
  !proposed && existing !== undefined && chosen === normalize(existing);

/** Field chốt gửi feedback sang OCR: field chỉ giữ từ thuốc cũ gửi rỗng, để OCR không đếm là người dùng điền thêm. */
export function toFeedbackFields(
  extracted: Record<OcrFieldKey, string>,
  final: Record<OcrFieldKey, string>,
  existing?: Record<OcrFieldKey, string>,
): Record<OcrFieldKey, string> {
  const fields = { ...final };
  for (const key of OCR_FIELD_KEYS) {
    if (isKept(normalize(extracted[key]), normalize(final[key]), existing?.[key])) fields[key] = '';
  }
  return fields;
}

function classify(proposed: string, final: string, minorThreshold: number) {
  if (proposed === final) return { status: 'unchanged' as const, similarity: 1 };
  if (!proposed) return { status: 'filled' as const, similarity: 0 };
  if (!final) return { status: 'cleared' as const, similarity: 0 };
  const ratio = 1 - distance(proposed, final) / Math.max(proposed.length, final.length);
  const similarity = Math.round(ratio * 1000) / 1000;
  return { status: similarity >= minorThreshold ? ('minor' as const) : ('major' as const), similarity };
}

/**
 * So field máy trích với field chốt khi lưu. `existing` là giá trị đang có của thuốc đích: field máy không trích được mà
 * giữ nguyên giá trị đó thì không tính là người dùng tự điền.
 */
export function compareLeafletFields(
  extracted: Record<OcrFieldKey, string>,
  final: Record<OcrFieldKey, string>,
  minorThreshold: number,
  existing?: Record<OcrFieldKey, string>,
): LeafletFieldDiff {
  const fields = {} as LeafletFieldDiff['fields'];
  const summary: LeafletFieldDiff['summary'] = { unchanged: 0, minor: 0, major: 0, filled: 0, cleared: 0 };
  for (const key of OCR_FIELD_KEYS) {
    const proposed = normalize(extracted[key]);
    const chosen = normalize(final[key]);
    fields[key] = isKept(proposed, chosen, existing?.[key])
      ? { status: 'unchanged', similarity: 1 }
      : classify(proposed, chosen, minorThreshold);
    summary[fields[key].status] += 1;
  }
  return { fields, summary };
}
