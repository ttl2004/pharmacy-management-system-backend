-- Sửa lỗi Lịch sử đồng bộ.

-- Các trang thuốc đã ghi xong của đợt (tiếp tục sau tạm dừng không đếm trùng trang/duplicates).
ALTER TABLE "drug_sync_runs" ADD COLUMN IF NOT EXISTS "donePages" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];

-- Chỉ mục tra cứu thuốc theo mã trong danh sách chi tiết của đợt.
CREATE INDEX IF NOT EXISTS "drug_sync_run_items_runId_code_idx" ON "drug_sync_run_items"("runId", "code");

-- Mặc định số ngày giữ lịch sử đồng bộ (DB đã seed trước khi có key này).
INSERT INTO "system_settings" ("key", "value", "type", "group", "metadata")
VALUES (
  'dqg.sync_history_retention_days', '30'::jsonb, 'integer', 'dqg',
  '{"description": "Số ngày giữ danh sách thuốc/đơn vị chi tiết của mỗi đợt đồng bộ (7-365)", "unit": "ngày"}'::jsonb
)
ON CONFLICT ("key") DO NOTHING;

-- Chụp mọi xung đột PENDING vào đợt thuốc mới nhất (kể cả PENDING gắn đợt cũ), isNew = tạo ở chính đợt này.
INSERT INTO "drug_sync_run_conflicts" ("runId", "conflictId", "isNew")
SELECT r."id", c."id", COALESCE(c."syncRunId" = r."id", false)
FROM "drug_field_conflicts" c
CROSS JOIN (
  SELECT "id" FROM "drug_sync_runs"
  WHERE "kind" IN ('FULL', 'INCREMENTAL') AND "parentRunId" IS NULL
  ORDER BY "createdAt" DESC LIMIT 1
) r
WHERE c."status" = 'PENDING'
ON CONFLICT DO NOTHING;

-- Đếm lại 3 số liệu xung đột của đợt đó cho khớp cách chốt trong ứng dụng.
UPDATE "drug_sync_runs" r SET
  "conflictsNew" = t."fresh",
  "conflictsCarried" = t."carried",
  "conflictsAutoClosed" = t."auto"
FROM (
  SELECT l."id",
    count(*) FILTER (WHERE s."isNew"
      AND NOT (c."status" = 'SUPERSEDED' AND c."resolvedAt" >= COALESCE(l."startedAt", l."createdAt"))) AS "fresh",
    count(*) FILTER (WHERE NOT s."isNew"
      AND NOT (c."status" = 'SUPERSEDED' AND c."resolvedAt" >= COALESCE(l."startedAt", l."createdAt"))) AS "carried",
    count(*) FILTER (WHERE c."status" = 'SUPERSEDED'
      AND c."resolvedAt" >= COALESCE(l."startedAt", l."createdAt")) AS "auto"
  FROM (
    SELECT "id", "startedAt", "createdAt" FROM "drug_sync_runs"
    WHERE "kind" IN ('FULL', 'INCREMENTAL') AND "parentRunId" IS NULL
    ORDER BY "createdAt" DESC LIMIT 1
  ) l
  JOIN "drug_sync_run_conflicts" s ON s."runId" = l."id"
  JOIN "drug_field_conflicts" c ON c."id" = s."conflictId"
  GROUP BY l."id"
) t
WHERE r."id" = t."id";
