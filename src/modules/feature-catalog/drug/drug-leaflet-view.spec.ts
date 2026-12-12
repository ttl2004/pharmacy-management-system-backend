import { SIMPLE_FIELD_MAP } from '../drug-leaflet/ocr-field-mapping';
import { LEAFLET_VIEW_FIELDS, toLeafletFields, toLeafletLevel, toUnitViews } from './drug-leaflet-view';

describe('drug-leaflet-view', () => {
  it('ánh xạ đủ 12 trường theo SIMPLE_FIELD_MAP (mỗi tên trường có đúng một khoá OCR)', () => {
    const columns = SIMPLE_FIELD_MAP.map(([, column]) => column as string);
    for (const name of LEAFLET_VIEW_FIELDS) expect(columns.filter((c) => c === name)).toHaveLength(1);
    expect(LEAFLET_VIEW_FIELDS).toHaveLength(12);
  });

  it('khoá OCR -> tên trường; trường ngoài 12 (số đăng ký, tên, hãng SX) không lấy', () => {
    const fields = toLeafletFields({
      dang_bao_che: 'Viên nén',
      lieu_dung_cach_dung: 'Uống',
      tac_dung_khong_mong_muon: 'Buồn nôn',
      than_trong: 'Thận',
      tuong_tac_thuoc: 'TT',
      phu_nu_co_thai_cho_con_bu: 'Thai',
      qua_lieu: 'QL',
      han_dung: '36 tháng',
      chong_chi_dinh: 'CCD',
      so_dang_ky: 'VD-1',
      ten_thuoc: 'X',
      nha_san_xuat: 'Y',
    });
    expect(fields).toMatchObject({
      dosageFormText: 'Viên nén',
      dosage: 'Uống',
      sideEffects: 'Buồn nôn',
      warnings: 'Thận',
      interactions: 'TT',
      pregnancyLactation: 'Thai',
      overdose: 'QL',
      shelfLife: '36 tháng',
      contraindications: 'CCD',
      indications: null,
    });
    expect(Object.keys(fields).sort()).toEqual([...LEAFLET_VIEW_FIELDS].sort());
  });

  it('finalFields null/không phải object -> toàn null', () => {
    expect(Object.values(toLeafletFields(null)).every((v) => v === null)).toBe(true);
    expect(Object.values(toLeafletFields('x')).every((v) => v === null)).toBe(true);
  });

  it('cấp độ: cột 0 EXTRACTED, 1 ATTACHED, 2 NONE; giá trị lạ -> NONE', () => {
    expect(toLeafletLevel(0)).toBe('EXTRACTED');
    expect(toLeafletLevel(1)).toBe('ATTACHED');
    expect(toLeafletLevel(2)).toBe('NONE');
    expect(toLeafletLevel(9)).toBe('NONE');
  });

  it('đơn vị sắp theo position', () => {
    const rows = [
      { drugId: 'a', position: 3, nationalUnitCode: 'C', gtin: null, nationalUnit: { name: 'Hộp' } },
      { drugId: 'a', position: 1, nationalUnitCode: 'A', gtin: 'g', nationalUnit: { name: ' ' } },
    ];
    expect(toUnitViews(rows).map((u) => [u.position, u.name])).toEqual([
      [1, 'A'],
      [3, 'Hộp'],
    ]);
  });
});
