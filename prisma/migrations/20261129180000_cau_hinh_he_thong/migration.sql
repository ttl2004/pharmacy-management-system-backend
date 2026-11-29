-- Cấu hình hệ thống (PHA-45): bảng cấu hình chung, view chỉ đọc nhóm "ocr" và role đọc cho dịch vụ OCR.
CREATE TABLE "system_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "type" TEXT NOT NULL,
    "group" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("key")
);
CREATE INDEX "system_settings_group_idx" ON "system_settings"("group");

-- CASE đảm bảo thứ tự đánh giá: chỉ ép kiểu numeric khi value đã là number.
ALTER TABLE "system_settings"
    ADD CONSTRAINT "system_settings_type_check"
        CHECK ("type" IN ('string', 'integer', 'number', 'boolean', 'object', 'array')),
    ADD CONSTRAINT "system_settings_metadata_object_check" CHECK (jsonb_typeof("metadata") = 'object'),
    ADD CONSTRAINT "system_settings_value_type_check" CHECK (
        CASE
            WHEN jsonb_typeof("value") = 'null' THEN TRUE
            WHEN "type" = 'integer' THEN
                CASE WHEN jsonb_typeof("value") = 'number'
                     THEN ("value" #>> '{}')::numeric % 1 = 0 ELSE FALSE END
            ELSE jsonb_typeof("value") = "type"
        END
    );

-- OCR chỉ đọc nhóm "ocr" qua view (view chạy bằng quyền owner nên reader không cần quyền trên bảng gốc).
CREATE VIEW "ocr_settings" AS
    SELECT "key", "value", "type", "metadata" FROM "system_settings" WHERE "group" = 'ocr';

-- Role là đối tượng cấp cluster: tạo lại không lỗi (shadow DB của migrate dev, nhiều DB cùng cluster).
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ocr_config_reader') THEN
        CREATE ROLE ocr_config_reader NOLOGIN;
    END IF;
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO ocr_config_reader', current_schema());
END
$$;
GRANT SELECT ON "ocr_settings" TO ocr_config_reader;
