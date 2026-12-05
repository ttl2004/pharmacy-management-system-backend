import { levelLabel } from './corpus-section-catalog';

/** `ddinterId` -> tối đa 3 tên hoạt chất tiếng Việt khác tên DDInter. */
export type VietnameseNameMap = Map<string, string[]>;

export interface PairRow {
  id: number;
  ddinterIdA: string;
  drugA: string;
  ddinterIdB: string;
  drugB: string;
  level: string;
  interaction: string | null;
  management: string | null;
}

export interface DiseaseRow {
  id: number;
  drugId: string;
  drugName: string;
  severity: string;
  diseaseName: string;
  description: string | null;
}

export interface FoodRow {
  id: number;
  drugId: string;
  drugName: string;
  severity: string;
  foodName: string;
  description: string | null;
  management: string | null;
  mechanism: string | null;
}

const MAX_VI_NAMES = 3;

export function ddinterDisplayName(name: string, viNames: string[]): string {
  const others = viNames.filter((vi) => vi.toLowerCase() !== name.toLowerCase()).slice(0, MAX_VI_NAMES);
  return others.length ? `${name} (${others.join(', ')})` : name;
}

const display = (id: string, name: string, names: VietnameseNameMap): string =>
  ddinterDisplayName(name, names.get(id) ?? []);

const lines = (...parts: (string | false | null)[]): string => parts.filter(Boolean).join('\n');

export function buildPairText(p: PairRow, names: VietnameseNameMap): string {
  return lines(
    `Tương tác thuốc: ${display(p.ddinterIdA, p.drugA, names)} + ${display(p.ddinterIdB, p.drugB, names)} | Mức độ: ${levelLabel(p.level)}`,
    !!p.interaction && `Mô tả: ${p.interaction}`,
    !!p.management && `Xử trí: ${p.management}`,
  );
}

export function buildUnknownText(ddinterId: string, name: string, others: string[], names: VietnameseNameMap): string {
  const shown = display(ddinterId, name, names);
  return lines(
    `Hoạt chất: ${shown} | Mục: Tương tác thuốc chưa rõ mức độ`,
    `DDInter có ghi nhận ${shown} có thể tương tác với các thuốc dưới đây,`,
    'nhưng chưa xác định được mức độ, cơ chế và cách xử trí.',
    'Khi dùng chung, nên thận trọng và hỏi ý kiến bác sĩ hoặc dược sĩ.',
    `Danh sách: ${others.join(', ')}`,
  );
}

export function buildDiseaseText(r: DiseaseRow, names: VietnameseNameMap): string {
  return lines(
    `Hoạt chất: ${display(r.drugId, r.drugName, names)} | Mục: Tương tác với bệnh`,
    `Bệnh: ${r.diseaseName} | Mức độ: ${levelLabel(r.severity)}`,
    !!r.description && `Mô tả: ${r.description}`,
  );
}

export function buildFoodText(r: FoodRow, names: VietnameseNameMap): string {
  return lines(
    `Hoạt chất: ${display(r.drugId, r.drugName, names)} | Mục: Tương tác với thức ăn`,
    [`Thức ăn: ${r.foodName}`, `Mức độ: ${levelLabel(r.severity)}`, r.mechanism && `Cơ chế: ${r.mechanism}`]
      .filter(Boolean)
      .join(' | '),
    !!r.description && `Mô tả: ${r.description}`,
    !!r.management && `Xử trí: ${r.management}`,
  );
}
