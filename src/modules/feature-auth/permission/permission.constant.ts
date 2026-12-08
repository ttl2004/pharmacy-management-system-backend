/**
 * Danh mục quyền của hệ thống — nguồn chân lý duy nhất.
 *
 * Thêm nghiệp vụ mới thì thêm dòng vào đây rồi chạy `npm run seed:permissions`.
 * Không có API tạo quyền vì một quyền không gắn endpoint nào là quyền chết.
 */
export const PERMISSION_CATALOG = [
  { code: 'branch:read', name: 'Xem chi nhánh', module: 'branch', sortOrder: 1 },
  { code: 'branch:create', name: 'Tạo chi nhánh', module: 'branch', sortOrder: 2 },
  { code: 'branch:update', name: 'Sửa chi nhánh', module: 'branch', sortOrder: 3 },
  { code: 'branch:delete', name: 'Xoá chi nhánh', module: 'branch', sortOrder: 4 },
  { code: 'permission:read', name: 'Xem ma trận phân quyền', module: 'permission', sortOrder: 1 },
  { code: 'permission:update', name: 'Sửa ma trận phân quyền', module: 'permission', sortOrder: 2 },
  { code: 'user:role:update', name: 'Đổi vai trò người dùng', module: 'user', sortOrder: 1 },
  { code: 'user:read', name: 'Xem danh sách người dùng', module: 'user', sortOrder: 2 },
  { code: 'user:create', name: 'Tạo người dùng', module: 'user', sortOrder: 3 },
  { code: 'user:update', name: 'Sửa người dùng', module: 'user', sortOrder: 4 },
  { code: 'user:delete', name: 'Xoá người dùng', module: 'user', sortOrder: 5 },
  { code: 'category:read', name: 'Xem nhóm sản phẩm', module: 'category', sortOrder: 1 },
  { code: 'category:create', name: 'Tạo nhóm sản phẩm', module: 'category', sortOrder: 2 },
  { code: 'category:update', name: 'Sửa nhóm sản phẩm', module: 'category', sortOrder: 3 },
  { code: 'category:delete', name: 'Xoá nhóm sản phẩm', module: 'category', sortOrder: 4 },
  { code: 'manufacturer:read', name: 'Xem hãng sản xuất', module: 'manufacturer', sortOrder: 1 },
  { code: 'manufacturer:create', name: 'Tạo hãng sản xuất', module: 'manufacturer', sortOrder: 2 },
  { code: 'manufacturer:update', name: 'Sửa hãng sản xuất', module: 'manufacturer', sortOrder: 3 },
  { code: 'manufacturer:delete', name: 'Xoá hãng sản xuất', module: 'manufacturer', sortOrder: 4 },
  { code: 'unit:read', name: 'Xem đơn vị tính', module: 'unit', sortOrder: 1 },
  { code: 'unit:create', name: 'Tạo đơn vị tính', module: 'unit', sortOrder: 2 },
  { code: 'unit:update', name: 'Sửa đơn vị tính', module: 'unit', sortOrder: 3 },
  { code: 'unit:delete', name: 'Xoá đơn vị tính', module: 'unit', sortOrder: 4 },
  { code: 'product:read', name: 'Xem sản phẩm', module: 'product', sortOrder: 1 },
  { code: 'product:create', name: 'Tạo sản phẩm', module: 'product', sortOrder: 2 },
  { code: 'product:update', name: 'Sửa sản phẩm', module: 'product', sortOrder: 3 },
  { code: 'product:delete', name: 'Xoá sản phẩm', module: 'product', sortOrder: 4 },
  { code: 'drug:read', name: 'Xem danh mục thuốc CSDL Dược', module: 'drug', sortOrder: 1 },
  { code: 'drug:sync', name: 'Đồng bộ danh mục thuốc từ CSDL Dược', module: 'drug', sortOrder: 2 },
  { code: 'drug:conflict:read', name: 'Xem xung đột dữ liệu thuốc khi đồng bộ', module: 'drug', sortOrder: 3 },
  { code: 'drug:conflict:resolve', name: 'Duyệt xung đột dữ liệu thuốc khi đồng bộ', module: 'drug', sortOrder: 4 },
  { code: 'supplier:read', name: 'Xem nhà cung cấp', module: 'supplier', sortOrder: 1 },
  { code: 'supplier:create', name: 'Tạo nhà cung cấp', module: 'supplier', sortOrder: 2 },
  { code: 'supplier:update', name: 'Sửa nhà cung cấp', module: 'supplier', sortOrder: 3 },
  { code: 'supplier:delete', name: 'Xoá nhà cung cấp', module: 'supplier', sortOrder: 4 },
  { code: 'goods-receipt:read', name: 'Xem phiếu nhập kho', module: 'goods-receipt', sortOrder: 1 },
  { code: 'goods-receipt:create', name: 'Lập và sửa phiếu nhập nháp', module: 'goods-receipt', sortOrder: 2 },
  {
    code: 'goods-receipt:confirm',
    name: 'Xác nhận phiếu nhập, cập nhật thanh toán',
    module: 'goods-receipt',
    sortOrder: 3,
  },
  { code: 'goods-receipt:cancel', name: 'Huỷ phiếu nhập', module: 'goods-receipt', sortOrder: 4 },
  { code: 'stock:read', name: 'Xem tồn kho, sổ kho và báo cáo kho', module: 'stock', sortOrder: 1 },
  { code: 'branch-product:read', name: 'Xem ngưỡng tồn theo chi nhánh', module: 'branch-product', sortOrder: 1 },
  { code: 'branch-product:update', name: 'Đặt ngưỡng tồn theo chi nhánh', module: 'branch-product', sortOrder: 2 },
  { code: 'audit-log:read', name: 'Xem nhật ký thao tác', module: 'audit-log', sortOrder: 1 },
  { code: 'security-event:read', name: 'Xem sự kiện bảo mật', module: 'security-event', sortOrder: 1 },
  { code: 'transfer:read', name: 'Xem phiếu điều chuyển', module: 'transfer', sortOrder: 1 },
  { code: 'transfer:create', name: 'Lập phiếu điều chuyển (chi nhánh gửi)', module: 'transfer', sortOrder: 2 },
  { code: 'transfer:ship', name: 'Xuất hàng điều chuyển (chi nhánh gửi)', module: 'transfer', sortOrder: 3 },
  { code: 'transfer:receive', name: 'Nhận hàng điều chuyển (chi nhánh nhận)', module: 'transfer', sortOrder: 4 },
  { code: 'transfer:cancel', name: 'Huỷ phiếu điều chuyển (chi nhánh gửi)', module: 'transfer', sortOrder: 5 },
  {
    code: 'stock-adjustment:read',
    name: 'Xem phiếu kiểm kê, huỷ hàng, trả NCC',
    module: 'stock-adjustment',
    sortOrder: 1,
  },
  { code: 'stock-adjustment:create', name: 'Lập phiếu điều chỉnh nháp', module: 'stock-adjustment', sortOrder: 2 },
  {
    code: 'stock-adjustment:confirm',
    name: 'Xác nhận phiếu điều chỉnh (ghi sổ kho)',
    module: 'stock-adjustment',
    sortOrder: 3,
  },
  { code: 'stock-adjustment:cancel', name: 'Huỷ phiếu điều chỉnh nháp', module: 'stock-adjustment', sortOrder: 4 },
  // Loại xuất dùng nội bộ là danh mục TOÀN CHUỖI: chỉ ADMIN thêm/sửa/xoá; PM, nhân viên chỉ chọn khi lập phiếu.
  {
    code: 'internal-use-type:manage',
    name: 'Quản lý loại xuất dùng nội bộ',
    module: 'internal-use-type',
    sortOrder: 1,
  },
  { code: 'stock-batch:block', name: 'Khoá, mở khoá, thu hồi lô', module: 'stock-batch', sortOrder: 1 },
  { code: 'order:read', name: 'Xem đơn hàng', module: 'order', sortOrder: 1 },
  { code: 'order:create', name: 'Lập và sửa đơn tại quầy', module: 'order', sortOrder: 2 },
  { code: 'order:pay', name: 'Thu tiền đơn tại quầy', module: 'order', sortOrder: 3 },
  { code: 'order:cancel', name: 'Huỷ đơn chờ thu', module: 'order', sortOrder: 4 },
  // Tách khỏi `order:cancel` (M3): huỷ hoá đơn ĐÃ THU là lấy tiền khỏi két — mặc định chỉ quản lý/admin.
  { code: 'order:void', name: 'Huỷ hoá đơn đã thu (hoàn tiền)', module: 'order', sortOrder: 5 },
  // Đơn chờ thu là của nhân viên lập ra: sửa/thu/huỷ đơn của người khác chỉ quản lý/admin (mặc định không cấp cho SALES_STAFF).
  { code: 'order:handle-others', name: 'Xử lý đơn chờ của người khác', module: 'order', sortOrder: 6 },
  // Dược sĩ duyệt tại quầy khi giỏ có cảnh báo tương tác nghiêm trọng — mặc định không cấp cho SALES_STAFF.
  { code: 'order:approve-interaction', name: 'Duyệt cảnh báo tương tác thuốc', module: 'order', sortOrder: 7 },
  // Sửa ghi chú trong danh mục tương tác thuốc (xem danh mục thì chỉ cần đăng nhập).
  { code: 'interaction-note:update', name: 'Sửa ghi chú danh mục tương tác thuốc', module: 'interaction-note', sortOrder: 1 },
  // Khai trước cho các màn giao diện đã có — endpoint sẽ gắn khi làm nghiệp vụ tương ứng (đợt tích hợp FE 0b).
  { code: 'customer:read', name: 'Xem khách hàng', module: 'customer', sortOrder: 1 },
  { code: 'customer:create', name: 'Tạo khách hàng', module: 'customer', sortOrder: 2 },
  { code: 'customer:update', name: 'Sửa khách hàng', module: 'customer', sortOrder: 3 },
  { code: 'customer:delete', name: 'Xoá khách hàng (chưa có đơn)', module: 'customer', sortOrder: 4 },
  { code: 'customer:manage', name: 'Đổi SĐT, ngừng hoạt động khách hàng', module: 'customer', sortOrder: 5 },
  { code: 'health-record:read', name: 'Xem bệnh sử khách hàng', module: 'health-record', sortOrder: 1 },
  { code: 'health-record:create', name: 'Khai bệnh sử khách hàng', module: 'health-record', sortOrder: 2 },
  {
    code: 'health-record:invalidate',
    name: 'Đánh dấu bệnh sử không còn đúng',
    module: 'health-record',
    sortOrder: 3,
  },
  { code: 'customer-debt:read', name: 'Xem công nợ khách hàng', module: 'customer-debt', sortOrder: 1 },
  { code: 'supplier-debt:read', name: 'Xem công nợ nhà cung cấp', module: 'supplier-debt', sortOrder: 1 },
  {
    code: 'supplier-debt:write',
    name: 'Thanh toán, điều chỉnh công nợ nhà cung cấp',
    module: 'supplier-debt',
    sortOrder: 2,
  },
  { code: 'price-book:update', name: 'Sửa giá bán, tạo / sửa / xoá bảng giá', module: 'price-book', sortOrder: 1 },
  { code: 'report:read', name: 'Xem báo cáo', module: 'report', sortOrder: 1 },
  { code: 'report:reconcile', name: 'Xem nhật ký và chạy đối soát doanh thu', module: 'report', sortOrder: 2 },
  // Thống kê toàn chuỗi, gồm câu hỏi / câu trả lời bị đánh giá xấu của mọi người: mặc định chỉ ADMIN.
  { code: 'assistant-usage:read', name: 'Xem thống kê chatbot', module: 'assistant-usage', sortOrder: 1 },
  { code: 'ocr-usage:read', name: 'Xem thống kê OCR', module: 'ocr-usage', sortOrder: 1 },
  { code: 'dqg:read', name: 'Xem ghép mã và nhật ký liên thông Dược Quốc gia', module: 'dqg', sortOrder: 1 },
  { code: 'dqg:write', name: 'Ghép mã thuốc với CSDL Dược Quốc gia', module: 'dqg', sortOrder: 2 },
  { code: 'dqg:send', name: 'Gửi và kiểm tra phiếu liên thông Dược Quốc gia', module: 'dqg', sortOrder: 3 },
  {
    code: 'dqg:connect',
    name: 'Kết nối / huỷ kết nối CSDL Dược (chỉ Quản trị toàn hệ thống)',
    module: 'dqg',
    sortOrder: 4,
  },
  // Cấu hình chung toàn hệ thống (gồm API key tốn phí): cố ý KHÔNG cấp mặc định cho vai trò nào, chỉ SUPER_ADMIN.
  // Muốn mở cho vai trò khác thì tự tick trên ma trận quyền.
  { code: 'system-setting:read', name: 'Xem cấu hình hệ thống', module: 'system-setting', sortOrder: 1 },
  { code: 'system-setting:update', name: 'Sửa cấu hình hệ thống', module: 'system-setting', sortOrder: 2 },
] as const;

/**
 * Quyền chỉ SUPER_ADMIN dùng (chặn cứng theo vai trò ở service): ẩn khỏi danh mục trên màn phân quyền và không cho cấp
 * thêm cho vai trò nào, để không ai tick nhầm một quyền không có tác dụng.
 */
export const SUPER_ADMIN_ONLY_PERMISSIONS: readonly string[] = ['dqg:connect'];

export type PermissionCode = (typeof PERMISSION_CATALOG)[number]['code'];

export const PERMISSION_CODES: readonly PermissionCode[] = PERMISSION_CATALOG.map((item) => item.code);
