-- Sổ kho gom theo phiếu, xem toàn chuỗi (không lọc chi nhánh): đọc bút toán mới nhất theo (createdAt, id).
-- Chỉ thêm chỉ mục, không đổi dữ liệu.
--
-- LƯU Ý PRODUCTION: CREATE INDEX thường KHOÁ GHI bảng stock_movements trong lúc build (bảng sổ kho lớn có thể mất vài
-- giây tới vài phút; đọc vẫn bình thường). Muốn không chặn ghi, tạo trước bằng tay ngoài giờ cao điểm:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "stock_movements_createdAt_id_idx" ON "stock_movements"("createdAt", "id");
-- rồi đánh dấu migration đã áp dụng thay vì chạy lại:
--   npx prisma migrate resolve --applied 20261203190000_so_kho_chi_muc_thoi_gian
-- (CONCURRENTLY không chạy được trong transaction của Prisma migrate nên không đặt thẳng trong file này.)
CREATE INDEX IF NOT EXISTS "stock_movements_createdAt_id_idx" ON "stock_movements"("createdAt", "id");
