-- Kiểm kho: lưu tồn lô lúc xác nhận (trước khi cộng chênh lệch) để gửi CSDL Dược đúng số thực tế.
ALTER TABLE "stock_adjustment_items" ADD COLUMN IF NOT EXISTS "bookQuantityAtConfirm" INTEGER;

-- Chỉ mục một phần cho nguồn quét phiếu kiểm kho (theo updatedAt).
CREATE INDEX IF NOT EXISTS "stock_adjustments_stock_take_updatedAt_idx"
  ON "stock_adjustments" ("updatedAt", "id")
  WHERE "type" = 'STOCK_TAKE' AND "confirmedAt" IS NOT NULL;

-- Con trỏ id=2 (quét phiếu kiểm kho theo updatedAt) khởi tạo = now() để không quét lại lịch sử phiếu đã gửi.
-- Ngoại lệ: phiếu kiểm toàn dòng khớp (không có movement) đã xác nhận sau lúc kết nối mà chưa có phiếu DQG nào
-- thì lùi con trỏ về trước phiếu sớm nhất đó để được tạo phiếu chờ.
INSERT INTO "dqg_cursor" ("id", "lastCreatedAt")
VALUES (
  2,
  COALESCE(
    (
      SELECT MIN(a."updatedAt") - interval '1 second'
      FROM "stock_adjustments" a
      JOIN "branch_dqg_connections" c ON c."branchId" = a."branchId" AND c."disconnectedAt" IS NULL
      WHERE a."type" = 'STOCK_TAKE' AND a."status" = 'CONFIRMED' AND a."confirmedAt" >= c."connectedAt"
        AND NOT EXISTS (SELECT 1 FROM "stock_movements" m WHERE m."refType" = 'STOCK_ADJUSTMENT' AND m."refId" = a."id")
        AND NOT EXISTS (SELECT 1 FROM "dqg_submissions" s WHERE s."refId" = a."id")
    ),
    now()
  )
)
ON CONFLICT ("id") DO NOTHING;
