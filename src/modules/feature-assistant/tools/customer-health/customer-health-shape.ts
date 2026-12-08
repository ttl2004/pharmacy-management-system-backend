import { toVnDate } from '../../../feature-customer/health-summary/health-summary-input';
import type { CartPastInteraction } from './customer-health-interactions';
import type { HealthRecordRow, PurchaseRow } from './customer-health-sources';

/** Mỗi bản bệnh sử cắt còn chừng này ký tự (gốc tối đa 4000) và cả kết quả không vượt trần ký tự JSON. */
export const RECORD_CONTENT_MAX = 500;
export const PROFILE_MAX_CHARS = 30_000;
const NO_LABEL = 'Không ghi';

export interface ProfilePerson {
  forWhom: string;
  records: { content: string; date: string }[];
  purchases: { productName: string; quantity: number; unitName: string; date: string }[];
}

export interface DrugDiseaseNote {
  productName: string;
  diseases: { name: string; severity: string; description: string | null }[];
}

/** Hồ sơ trả cho AI. KHÔNG có tên, SĐT, email, địa chỉ, CCCD, tên nhân viên, giá, mã đơn, chi nhánh. */
export interface CustomerHealthProfile {
  customerCode: string;
  people: ProfilePerson[];
  cart: { name: string; forWhom: string | null }[];
  drugDrug: CartPastInteraction[];
  drugDisease: DrugDiseaseNote[];
  notes: string[];
}

export interface ShapeInput {
  customerCode: string;
  records: HealthRecordRow[];
  purchases: PurchaseRow[];
  cart: { name: string; forWhom: string | null }[];
  drugDrug: CartPastInteraction[];
  drugDisease: DrugDiseaseNote[];
  notes: string[];
}

const cut = (text: string) => (text.length > RECORD_CONTENT_MAX ? `${text.slice(0, RECORD_CONTENT_MAX)}...` : text);

/** Nhóm theo nhãn "Mua cho" (trim, không phân biệt hoa thường); hiển thị bằng nhãn gặp đầu tiên. */
function groupByPerson(records: HealthRecordRow[], purchases: PurchaseRow[]): ProfilePerson[] {
  const people = new Map<string, ProfilePerson>();
  const personOf = (label: string | null): ProfilePerson => {
    const shown = label?.trim() || NO_LABEL;
    const key = shown.toLowerCase();
    let person = people.get(key);
    if (!person) {
      person = { forWhom: shown, records: [], purchases: [] };
      people.set(key, person);
    }
    return person;
  };
  for (const r of records) personOf(r.forWhom).records.push({ content: cut(r.content), date: toVnDate(r.at) });
  for (const p of purchases) {
    personOf(p.forWhom).purchases.push({
      productName: p.productName,
      quantity: p.quantity,
      unitName: p.unitName,
      date: toVnDate(p.at),
    });
  }
  return [...people.values()];
}

/** Bỏ mục cũ nhất (ngày nhỏ nhất) trong `kind` của mọi người. Trả mục đã bỏ, null = không còn mục nào. */
function dropOldest(people: ProfilePerson[], kind: 'purchases' | 'records'): object | null {
  let target: ProfilePerson | null = null;
  let oldest = '9999-99-99';
  for (const person of people) {
    const last = person[kind][person[kind].length - 1]; // mỗi nhóm đã sắp mới -> cũ
    if (last && last.date <= oldest) {
      oldest = last.date;
      target = person;
    }
  }
  if (!target) return null;
  return target[kind].pop() ?? null;
}

export function shapeCustomerHealthProfile(input: ShapeInput): HoSoKhachChoAi {
  const people = groupByPerson(input.records, input.purchases);
  const profile: CustomerHealthProfile = {
    customerCode: input.customerCode,
    people,
    cart: input.cart,
    drugDrug: input.drugDrug,
    drugDisease: input.drugDisease,
    notes: [...input.notes],
  };

  // Vượt ngân sách thì bỏ dần dòng đơn cũ nhất, hết rồi mới tới bệnh sử cũ nhất.
  // Đo độ dài một lần rồi trừ dần theo mục bị bỏ (+1 cho dấu phẩy), không stringify lại cả hồ sơ mỗi vòng.
  let size = JSON.stringify(profile).length;
  let trimmed = false;
  while (size > PROFILE_MAX_CHARS) {
    const dropped = dropOldest(people, 'purchases') ?? dropOldest(people, 'records');
    if (!dropped) break;
    size -= JSON.stringify(dropped).length + 1;
    trimmed = true;
  }
  if (trimmed) profile.notes.push('Đã cắt bớt dữ liệu cũ cho vừa giới hạn độ dài');
  profile.people = people.filter((person) => person.records.length || person.purchases.length);
  return toAiView(profile);
}

const SEVERITY_VI: Record<string, string> = {
  major: 'nghiêm trọng',
  moderate: 'trung bình',
  minor: 'nhẹ',
  unknown: 'chưa rõ mức độ',
};
const severityVi = (severity: string) => SEVERITY_VI[severity] ?? severity;

/**
 * Hồ sơ đúng dạng AI nhận: tên trường và giá trị bằng tiếng Việt. Tên trường tiếng Anh (drugDrug, samePerson...) từng bị
 * AI chép nguyên vào câu trả lời cho dược sĩ; không có tên tiếng Anh thì không còn gì để chép.
 */
export interface HoSoKhachChoAi {
  maKhach: string;
  nguoi: {
    muaCho: string;
    benhSu: { noiDung: string; ngay: string }[];
    thuocDaMua: { tenThuoc: string; soLuong: number; donVi: string; ngay: string }[];
  }[];
  gioHang: { tenThuoc: string; muaCho: string | null }[];
  tuongTacVoiThuocDaMua: {
    mucDo: string;
    hoatChat: string[];
    moTa: string;
    xuTri: string;
    thuocTrongGio: { ten: string; muaCho: string[] }[];
    thuocDaMua: { ten: string; muaCho: string[]; muaLanCuoi: string }[];
    cungNguoi: string;
  }[];
  luuYThuocBenh: { tenThuoc: string; benh: { ten: string; mucDo: string; moTa: string | null }[] }[];
  ghiChu: string[];
}

function toAiView(p: CustomerHealthProfile): HoSoKhachChoAi {
  return {
    maKhach: p.customerCode,
    nguoi: p.people.map((person) => ({
      muaCho: person.forWhom,
      benhSu: person.records.map((r) => ({ noiDung: r.content, ngay: r.date })),
      thuocDaMua: person.purchases.map((x) => ({
        tenThuoc: x.productName,
        soLuong: x.quantity,
        donVi: x.unitName,
        ngay: x.date,
      })),
    })),
    gioHang: p.cart.map((line) => ({ tenThuoc: line.name, muaCho: line.forWhom })),
    tuongTacVoiThuocDaMua: p.drugDrug.map((d) => ({
      mucDo: severityVi(d.severity),
      hoatChat: d.ingredients,
      moTa: d.description,
      xuTri: d.management,
      thuocTrongGio: d.cartProducts.map((x) => ({ ten: x.name, muaCho: x.forWhoms })),
      thuocDaMua: d.pastProducts.map((x) => ({ ten: x.name, muaCho: x.forWhoms, muaLanCuoi: x.lastBoughtAt })),
      cungNguoi: d.samePerson === 'match' ? 'cùng người' : 'chưa rõ có cùng người không',
    })),
    luuYThuocBenh: p.drugDisease.map((n) => ({
      tenThuoc: n.productName,
      benh: n.diseases.map((d) => ({ ten: d.name, mucDo: severityVi(d.severity), moTa: d.description })),
    })),
    ghiChu: p.notes,
  };
}
