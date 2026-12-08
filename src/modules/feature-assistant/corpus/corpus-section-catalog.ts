export interface ClinicalSectionDef {
  section: string;
  label: string;
  /** Tên cột (cũng là field Prisma) của bảng `drugs`. */
  drugColumn: string;
  /** Khoá trong `finalFields` của tờ HDSD đã gắn; null khi tờ HDSD không có mục này. */
  leafletKey: string | null;
}

export const CLINICAL_SECTIONS: readonly ClinicalSectionDef[] = [
  { section: 'chi_dinh', label: 'Chỉ định', drugColumn: 'indications', leafletKey: 'chi_dinh' },
  { section: 'lieu_dung', label: 'Liều dùng, cách dùng', drugColumn: 'dosage', leafletKey: 'lieu_dung_cach_dung' },
  { section: 'chong_chi_dinh', label: 'Chống chỉ định', drugColumn: 'contraindications', leafletKey: 'chong_chi_dinh' },
  { section: 'canh_bao', label: 'Cảnh báo, thận trọng', drugColumn: 'warnings', leafletKey: 'than_trong' },
  { section: 'tac_dung', label: 'Tác dụng', drugColumn: 'effects', leafletKey: null },
  {
    section: 'tac_dung_phu',
    label: 'Tác dụng không mong muốn',
    drugColumn: 'sideEffects',
    leafletKey: 'tac_dung_khong_mong_muon',
  },
  { section: 'tuong_tac', label: 'Tương tác (theo tờ HDSD)', drugColumn: 'interactions', leafletKey: 'tuong_tac_thuoc' },
  {
    section: 'thai_ky_cho_con_bu',
    label: 'Phụ nữ có thai, cho con bú',
    drugColumn: 'pregnancyLactation',
    leafletKey: 'phu_nu_co_thai_cho_con_bu',
  },
  { section: 'qua_lieu', label: 'Quá liều', drugColumn: 'overdose', leafletKey: 'qua_lieu' },
  { section: 'bao_quan', label: 'Bảo quản', drugColumn: 'storage', leafletKey: 'bao_quan' },
  { section: 'han_dung', label: 'Hạn dùng', drugColumn: 'shelfLife', leafletKey: 'han_dung' },
];

export const LEVEL_LABELS: Record<string, string> = {
  Major: 'Nghiêm trọng (Major)',
  Moderate: 'Trung bình (Moderate)',
  Minor: 'Nhẹ (Minor)',
};

export const levelLabel = (level: string): string => LEVEL_LABELS[level] ?? level;

export const SECTION_OVERVIEW = 'tong_quan';
/** Mục text HDSD gốc (PHA-86); KHÔNG nằm trong CLINICAL_SECTIONS nên overview không tính vào "Chưa có dữ liệu". */
export const SECTION_HDSD_GOC = 'hdsd_goc';
export const HDSD_GOC_LABEL = 'HDSD gốc';
export const SECTION_PAIR = 'tuong_tac_thuoc';
export const SECTION_UNKNOWN = 'tuong_tac_chua_ro';
export const SECTION_DISEASE = 'tuong_tac_benh';
export const SECTION_FOOD = 'tuong_tac_thuc_an';
