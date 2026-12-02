/** Tên bảng ghi vào `audit_logs.entityType` - một chỗ khai, tránh gõ sai chuỗi rải rác. */
export const CUSTOMER_AUDIT_ENTITY = {
  CUSTOMER: 'customers',
  CUSTOMER_GROUP: 'customer_groups',
  CUSTOMER_ADDRESS: 'customer_addresses',
  HEALTH_RECORD: 'health_records',
} as const;

/** Quyền riêng cho thao tác nhạy cảm: đổi SĐT (khoá tra cứu toàn chuỗi), ngừng/bật lại khách. */
export const CUSTOMER_MANAGE_PERMISSION = 'customer:manage';

/** Số dòng tối đa của ô tìm khách ở POS. */
export const CUSTOMER_SEARCH_LIMIT = 20;

/** Trần số dòng mỗi trang của danh sách khách và lịch sử đơn. */
export const CUSTOMER_MAX_PAGE_SIZE = 100;

/** Transaction ghi khách: vài câu lệnh, nhưng qua pooler nên không dùng mặc định 5 s của Prisma. */
export const CUSTOMER_TX_TIMEOUT_MS = 15_000;
export const CUSTOMER_TX_MAX_WAIT_MS = 5_000;
