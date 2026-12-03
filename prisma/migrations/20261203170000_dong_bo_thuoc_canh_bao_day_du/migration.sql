-- Đồng bộ thuốc: hàm lượng không cắt, lưu đủ cảnh báo, lưu giá trị cũ -> mới. Chỉ thêm/nới, không xoá dữ liệu.

-- 1) Hàm lượng thuốc: VARCHAR(100) -> TEXT.
ALTER TABLE "drugs" ALTER COLUMN "strength" TYPE TEXT;

-- 2) Cảnh báo đầy đủ của đợt đồng bộ.
ALTER TABLE "drug_sync_runs" ADD COLUMN "warningCount" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "drug_sync_run_warnings" (
  "id" BIGSERIAL NOT NULL,
  "runId" UUID NOT NULL,
  "message" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "drug_sync_run_warnings_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "drug_sync_run_warnings_runId_id_idx" ON "drug_sync_run_warnings"("runId", "id");
ALTER TABLE "drug_sync_run_warnings"
  ADD CONSTRAINT "drug_sync_run_warnings_runId_fkey" FOREIGN KEY ("runId") REFERENCES "drug_sync_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: đưa cảnh báo ở cột Json cũ vào bảng mới (bỏ dòng đếm "… và N cảnh báo khác"), giữ đúng thứ tự.
INSERT INTO "drug_sync_run_warnings" ("runId", "message", "createdAt")
SELECT r."id", e.msg, COALESCE(r."finishedAt", r."createdAt")
FROM "drug_sync_runs" r
CROSS JOIN LATERAL jsonb_array_elements_text(r."warnings") WITH ORDINALITY AS e(msg, ord)
WHERE jsonb_typeof(r."warnings") = 'array' AND e.msg NOT LIKE '… và % cảnh báo khác'
ORDER BY r."id", e.ord;

-- warningCount = số dòng thật + số "N" của dòng đếm phần dư (cảnh báo đã mất ở bản cũ nhưng vẫn được tính).
UPDATE "drug_sync_runs" r SET "warningCount" = (
  SELECT count(*) FROM jsonb_array_elements_text(r."warnings") e WHERE e NOT LIKE '… và % cảnh báo khác'
) + COALESCE((
  SELECT sum(substring(e FROM '^… và ([0-9]+) cảnh báo khác$')::int)
  FROM jsonb_array_elements_text(r."warnings") e WHERE e LIKE '… và % cảnh báo khác'
), 0)
WHERE jsonb_typeof(r."warnings") = 'array';

-- 3) Giá trị cũ -> mới trên dòng chi tiết của đợt.
ALTER TABLE "drug_sync_run_items" ADD COLUMN "changes" JSONB;
