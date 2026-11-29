import { createHash } from 'node:crypto';
import type { CsdlDuocDrug } from 'src/providers/csdl-duoc/csdl-duoc-catalog.client';

/** Tra tên theo mã từ `national_catalogs`; không có thì giữ mã. */
export interface SourceLookups {
  drugGroups: ReadonlyMap<string, string>;
  countries: ReadonlyMap<string, string>;
  routes: ReadonlyMap<string, string>;
}

export interface MappedPackaging {
  nationalUnitCode: string;
  gtin: string | null;
}

/** 13 cột nghiệp vụ của `drugs` lấy từ nguồn (ngày dạng `YYYY-MM-DD`). */
export interface MappedDrugColumns {
  code: string;
  name: string;
  registrationNumber: string | null;
  registeredAt: string | null;
  registrationExpiresAt: string | null;
  strength: string | null;
  ingredients: string | null;
  isPrescription: boolean;
  /** 0..6 theo docs API, ghi nguyên giá trị nguồn (không hợp lệ -> 0). */
  specialControlType: number;
  drugGroup: string | null;
  manufacturerName: string | null;
  countryOfOrigin: string | null;
  route: string | null;
}

/** Thuốc đã map, lưu ở `drug_sync_items.payload` (JSON: ngày giờ là chuỗi ISO). */
export interface StagedDrug {
  columns: MappedDrugColumns;
  oldRegistrationNumber: string | null;
  sourceUpdatedAt: string | null;
  packagings: MappedPackaging[];
}

/** Độ dài tối đa của khoá `drug_sync_items.code` / `drugs.code`. */
export const CODE_MAX_LENGTH = 50;

/** `2026-06-16T00:00:00` -> `2026-06-16`; không đúng dạng ngày thì null. */
function toDate(value: string | null): string | null {
  const day = value?.slice(0, 10);
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/** `last_update_time` không kèm múi giờ -> coi là UTC. */
function toTimestamp(value: string | null): string | null {
  if (!value) return null;
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(value);
  const date = new Date(hasZone ? value : `${value}Z`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Chuyển một thuốc nguồn sang 13 cột `drugs` + dữ liệu đi kèm. Hàm thuần. */
export function mapSourceDrug(raw: CsdlDuocDrug, lookups: SourceLookups): StagedDrug {
  const groupId = raw.drug_group_id;
  const country = raw.manufacturer?.country ?? null;
  const routeNames = (raw.routes ?? [])
    .map((r) => (r.id ? (lookups.routes.get(r.id) ?? r.name ?? r.id) : r.name))
    .filter((name): name is string => !!name);
  const control = raw.special_control_type;

  return {
    columns: {
      code: raw.id.slice(0, CODE_MAX_LENGTH),
      name: raw.name,
      registrationNumber: raw.registration_number,
      registeredAt: toDate(raw.approval_date),
      registrationExpiresAt: toDate(raw.expiry_date),
      strength: raw.strength,
      ingredients: raw.active_pharmaceutical_ingredient,
      isPrescription: raw.prescription_status === 1,
      specialControlType: control !== null && Number.isInteger(control) && control >= 0 && control <= 6 ? control : 0,
      drugGroup: groupId ? (lookups.drugGroups.get(groupId) ?? groupId) : null,
      manufacturerName: raw.manufacturer?.name ?? null,
      countryOfOrigin: country ? (lookups.countries.get(country) ?? country) : null,
      route: routeNames.length ? routeNames.join(', ') : null,
    },
    oldRegistrationNumber: raw.old_registration_number,
    sourceUpdatedAt: toTimestamp(raw.last_update_time),
    packagings: (raw.packagings ?? [])
      .filter((p): p is typeof p & { unit_id: string } => !!p.unit_id)
      .map((p) => ({ nationalUnitCode: p.unit_id, gtin: p.gtin })),
  };
}

/** sha256 của bản đã map + packagings (thứ tự khoá cố định nên JSON ổn định); không gồm `sourceUpdatedAt`. */
export function hashSourceDrug(staged: StagedDrug): string {
  const stable = JSON.stringify({
    columns: staged.columns,
    oldRegistrationNumber: staged.oldRegistrationNumber,
    packagings: staged.packagings,
  });
  return createHash('sha256').update(stable).digest('hex');
}

/** Chữ số đầu tiên của hàm lượng (`250 mg` -> `250`), dùng chọn bản đúng khi trùng id. */
function strengthNumber(strength: string | null): string | null {
  return strength?.match(/\d+(?:[.,]\d+)?/)?.[0] ?? null;
}

/**
 * Chọn 1 trong 2 thuốc trùng id: `last_update_time` mới nhất, rồi tên chứa số của hàm lượng, rồi tên theo thứ tự ổn
 * định. Trả `true` nếu `candidate` thắng `current`.
 */
export function betterDuplicate(candidate: StagedDrug, current: StagedDrug): boolean {
  const a = candidate.sourceUpdatedAt ?? '';
  const b = current.sourceUpdatedAt ?? '';
  if (a !== b) return a > b;
  const hit = (s: StagedDrug) => {
    const num = strengthNumber(s.columns.strength);
    return !!num && s.columns.name.includes(num);
  };
  if (hit(candidate) !== hit(current)) return hit(candidate);
  return candidate.columns.name < current.columns.name;
}
