/** 13 cột nghiệp vụ của `drugs` lấy từ nguồn CSDL Dược -> nhãn tiếng Việt hiển thị ở màn xung đột. */
export const DRUG_FIELD_LABELS: Record<string, string> = {
  code: 'Mã định danh',
  name: 'Tên thuốc',
  registrationNumber: 'Số đăng ký',
  registeredAt: 'Ngày cấp số đăng ký',
  registrationExpiresAt: 'Ngày hết hạn số đăng ký',
  strength: 'Hàm lượng',
  ingredients: 'Thành phần',
  isPrescription: 'Thuốc kê đơn',
  specialControlType: 'Loại kiểm soát đặc biệt',
  drugGroup: 'Nhóm thuốc',
  manufacturerName: 'Nhà sản xuất',
  countryOfOrigin: 'Nước sản xuất',
  route: 'Đường dùng',
};

export const DRUG_CONFLICT_FIELDS = Object.keys(DRUG_FIELD_LABELS);
