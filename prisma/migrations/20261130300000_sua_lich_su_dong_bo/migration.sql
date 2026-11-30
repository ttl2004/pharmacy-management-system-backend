-- Sửa lỗi Lịch sử đồng bộ.

-- Các trang thuốc đã ghi xong của đợt (tiếp tục sau tạm dừng không đếm trùng trang/duplicates).
ALTER TABLE "drug_sync_runs" ADD COLUMN IF NOT EXISTS "donePages" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
