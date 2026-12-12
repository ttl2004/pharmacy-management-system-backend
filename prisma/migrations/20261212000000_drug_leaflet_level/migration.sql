-- Ghi chú vận hành:
--  * TRUNCATE drug_leaflet_versions KHÔNG kích hoạt trigger (trigger mức dòng) -> sau TRUNCATE phải chạy lại thủ công câu
--    backfill ở cuối file (và đặt lại cấp 2 cho thuốc không còn version).
--  * Index một phần drugs_leaflet_level_name_idx không khai báo được trong schema.prisma, nên `prisma migrate dev` sẽ đề xuất
--    DROP INDEX: người tạo migration sau PHẢI xoá dòng đó khỏi migration mới.
-- Prisma chạy mỗi migration trong một transaction nên dùng SET LOCAL: ALTER TABLE chờ khoá quá 5s thì báo lỗi thay vì
-- xếp hàng lâu làm các lệnh đọc `drugs` đứng sau nó bị treo khi có transaction dài đang giữ bảng.
SET LOCAL lock_timeout = '5s';

-- Danh mục thuốc: cấp độ HDSD lưu sẵn trong drugs."leafletLevel" (0 = EXTRACTED, 1 = ATTACHED, 2 = NONE) để sắp/lọc/đếm
-- bằng index thay vì EXISTS trên drug_leaflet_versions cho từng thuốc. Cột do TRIGGER duy trì, code ứng dụng không ghi.
-- Cột có DEFAULT hằng nên ADD COLUMN không viết lại bảng (PG11+); bảng drugs bị khoá ngắn khi ADD COLUMN/CREATE INDEX/UPDATE backfill.
ALTER TABLE "drugs" ADD COLUMN IF NOT EXISTS "leafletLevel" SMALLINT NOT NULL DEFAULT 2;

-- Tính lại cấp độ của một thuốc. Version "đã trích" = finalFields không phải SQL NULL và không phải JSON null.
-- Chỉ ghi khi giá trị đổi để không sinh dòng chết thừa; không đụng updatedAt/updatedBy.
CREATE OR REPLACE FUNCTION "drug_leaflet_refresh_level"(p_drug_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  -- Khoá dòng thuốc TRƯỚC khi tính: trong READ COMMITTED, câu UPDATE sau đó lấy snapshot mới sau khi giữ khoá,
  -- nên thấy được version do transaction song song vừa commit (tránh ghi cấp độ cũ đè cấp mới).
  PERFORM 1 FROM "drugs" WHERE "id" = p_drug_id FOR UPDATE;

  UPDATE "drugs" d
  SET "leafletLevel" = CASE
    WHEN EXISTS (
      SELECT 1 FROM "drug_leaflet_versions" v
      WHERE v."drugId" = d."id" AND v."finalFields" IS NOT NULL AND jsonb_typeof(v."finalFields") <> 'null'
    ) THEN 0
    WHEN EXISTS (SELECT 1 FROM "drug_leaflet_versions" v WHERE v."drugId" = d."id") THEN 1
    ELSE 2
  END
  WHERE d."id" = p_drug_id
    AND d."leafletLevel" IS DISTINCT FROM CASE
    WHEN EXISTS (
      SELECT 1 FROM "drug_leaflet_versions" v
      WHERE v."drugId" = d."id" AND v."finalFields" IS NOT NULL AND jsonb_typeof(v."finalFields") <> 'null'
    ) THEN 0
    WHEN EXISTS (SELECT 1 FROM "drug_leaflet_versions" v WHERE v."drugId" = d."id") THEN 1
    ELSE 2
  END;
END;
$$;

-- Hàm trigger: thêm/sửa -> thuốc mới (NEW); sửa drugId hoặc xoá -> thuốc cũ (OLD). drugId NULL (bản chưa gắn thuốc) bỏ qua.
CREATE OR REPLACE FUNCTION "drug_leaflet_versions_level_trg"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."drugId" IS NOT NULL THEN PERFORM "drug_leaflet_refresh_level"(NEW."drugId"); END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW."drugId" IS NOT NULL THEN PERFORM "drug_leaflet_refresh_level"(NEW."drugId"); END IF;
    IF OLD."drugId" IS NOT NULL AND OLD."drugId" IS DISTINCT FROM NEW."drugId" THEN
      PERFORM "drug_leaflet_refresh_level"(OLD."drugId");
    END IF;
  ELSE
    IF OLD."drugId" IS NOT NULL THEN PERFORM "drug_leaflet_refresh_level"(OLD."drugId"); END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS "drug_leaflet_versions_level" ON "drug_leaflet_versions";
CREATE TRIGGER "drug_leaflet_versions_level"
  AFTER INSERT OR UPDATE OF "drugId", "finalFields" OR DELETE ON "drug_leaflet_versions"
  FOR EACH ROW EXECUTE FUNCTION "drug_leaflet_versions_level_trg"();

-- Backfill một lần cho dữ liệu sẵn có: chỉ chạm thuốc có version (phần còn lại đã đúng DEFAULT 2).
UPDATE "drugs" d
SET "leafletLevel" = CASE
  WHEN EXISTS (
    SELECT 1 FROM "drug_leaflet_versions" v
    WHERE v."drugId" = d."id" AND v."finalFields" IS NOT NULL AND jsonb_typeof(v."finalFields") <> 'null'
  ) THEN 0
  ELSE 1
END
WHERE EXISTS (SELECT 1 FROM "drug_leaflet_versions" v WHERE v."drugId" = d."id");

-- Trang danh sách sắp theo (cấp độ, tên, id); chỉ thuốc chưa xoá nên partial.
CREATE INDEX IF NOT EXISTS "drugs_leaflet_level_name_idx" ON "drugs" ("leafletLevel", "name", "id") WHERE "isDeleted" = false;
