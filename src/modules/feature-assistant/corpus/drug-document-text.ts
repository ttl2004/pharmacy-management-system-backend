import type { DrugCorpusRow, DrugIngredientMapping } from './builders/drug-corpus-rows.query';
import { HDSD_GOC_LABEL, type ClinicalSectionDef } from './corpus-section-catalog';
import { hasContent } from './corpus-text-presence';

const SPECIAL_CONTROL_LABELS = ['Không', 'Gây nghiện', 'Hướng thần', 'Tiền chất', 'Độc', 'Cấm', 'Phóng xạ'];

const splitList = (value: string | null): string[] =>
  (value ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);

const sameName = (a: string | null, b: string | null): boolean => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

const unique = (values: string[]): string[] => [...new Set(values)];

/** Tên quốc tế (DDInter) của một hoạt chất, chỉ khi khác tên ghi trên thuốc. */
function internationalName(row: DrugCorpusRow, name: string, index: number, total: number): string | null {
  const mapping: DrugIngredientMapping | undefined =
    row.mappings.find((m) => sameName(m.name, name)) ?? (row.mappings.length === total ? row.mappings[index] : undefined);
  if (!mapping?.ddinterId || !mapping.ddinterDrug) return null;
  return sameName(mapping.ddinterDrug, name) ? null : mapping.ddinterDrug;
}

/**
 * `withIntlNames`: `Paracetamol 500 mg (tên quốc tế: Acetaminophen)` (thân tổng quan);
 * ngược lại `Paracetamol (Acetaminophen) 500 mg` (header).
 */
export function formatIngredients(row: DrugCorpusRow, withIntlNames: boolean): string {
  const names = splitList(row.ingredients);
  const strengths = splitList(row.strength);
  const paired = names.length === strengths.length;
  const parts = names.map((name, i) => {
    const intl = internationalName(row, name, i, names.length);
    const strength = paired ? ` ${strengths[i]}` : '';
    if (withIntlNames) return `${name}${strength}${intl ? ` (tên quốc tế: ${intl})` : ''}`;
    return `${name}${intl ? ` (${intl})` : ''}${strength}`;
  });
  const joined = parts.join('; ');
  return paired || !strengths.length ? joined : `${joined} ${strengths.join('; ')}`.trim();
}

export function buildDrugHeader(row: DrugCorpusRow, sectionLabel: string): string {
  const ingredients = formatIngredients(row, false);
  return [`Thuốc: ${row.name}`, ingredients && `Hoạt chất: ${ingredients}`, `Mục: ${sectionLabel}`]
    .filter(Boolean)
    .join(' | ')
    .replace(/\s*\n\s*/g, ' ');
}

// Cột kiểu `date` được đọc thành nửa đêm UTC.
const formatDate = (date: Date): string =>
  `${String(date.getUTCDate()).padStart(2, '0')}/${String(date.getUTCMonth() + 1).padStart(2, '0')}/${date.getUTCFullYear()}`;

function registrationLine(row: DrugCorpusRow): string | null {
  if (!row.registrationNumber) return null;
  const from = row.registeredAt ? formatDate(row.registeredAt) : null;
  const to = row.registrationExpiresAt ? formatDate(row.registrationExpiresAt) : null;
  const validity = from && to ? `hiệu lực ${from} - ${to}` : from ? `hiệu lực từ ${from}` : to ? `hết hạn ${to}` : null;
  return `Số đăng ký: ${row.registrationNumber}${validity ? ` (${validity})` : ''}`;
}

/** Hoạt chất chưa khớp phải ghi rõ, để AI không suy ra "không có tương tác". */
function interactionLines(row: DrugCorpusRow): string[] {
  const matched = row.mappings.filter((m) => m.ddinterId);
  const unmatched = unique(row.mappings.filter((m) => !m.ddinterId).map((m) => m.name ?? '?'));
  if (!row.mappings.length) {
    return [`Dữ liệu tương tác: chưa có cho hoạt chất ${splitList(row.ingredients).join(', ') || 'của thuốc này'}`];
  }
  const lines: string[] = [];
  if (matched.length) {
    const nameOf = (m: DrugIngredientMapping) => m.ddinterDrug ?? m.name ?? m.ddinterId!;
    const unverified = unique(matched.filter((m) => m.needsReview).map(nameOf));
    const note = unverified.length ? `, ánh xạ tự động, chưa được dược sĩ xác nhận: ${unverified.join(', ')}` : '';
    lines.push(`Dữ liệu tương tác: có (DDInter: ${unique(matched.map(nameOf)).join(', ')}${note})`);
  }
  if (unmatched.length) lines.push(`Dữ liệu tương tác: chưa có cho hoạt chất ${unmatched.join(', ')}`);
  return lines;
}

export function buildDrugOverviewText(row: DrugCorpusRow, missingLabels: string[]): string {
  const dosageForm = hasContent(row.dosageFormText) ? row.dosageFormText : row.leaflet?.finalFields.dang_bao_che;
  const ingredients = formatIngredients(row, true);
  const country = row.countryOfOrigin ? ` (${row.countryOfOrigin})` : '';
  return [
    buildDrugHeader(row, 'Tổng quan'),
    `Tên thuốc: ${row.name}`,
    registrationLine(row),
    row.drugGroup && `Nhóm thuốc: ${row.drugGroup}`,
    `Thuốc kê đơn: ${row.isPrescription ? 'Có' : 'Không'}`,
    `Thuốc kiểm soát đặc biệt: ${SPECIAL_CONTROL_LABELS[row.specialControlType] ?? row.specialControlType}`,
    ingredients && `Hoạt chất: ${ingredients}`,
    hasContent(dosageForm) && `Dạng bào chế: ${dosageForm.trim()}`,
    row.manufacturerName && `Nhà sản xuất: ${row.manufacturerName}${country}`,
    ...interactionLines(row),
    missingLabels.length > 0 && `Chưa có dữ liệu trong corpus: ${missingLabels.join(', ')}`,
  ]
    .filter((line): line is string => !!line)
    .join('\n');
}

/** Doc mục `hdsd_goc`: header chuẩn + text HDSD đã chọn/làm sạch. */
export function buildDrugHdsdRawText(row: DrugCorpusRow, body: string): string {
  return `${buildDrugHeader(row, HDSD_GOC_LABEL)}\n${body}`;
}

export function buildDrugSectionText(row: DrugCorpusRow, def: ClinicalSectionDef, body: string): string {
  return `${buildDrugHeader(row, def.label)}\n${body}`;
}
