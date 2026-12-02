-- Tìm ở tab ánh xạ thuốc → hoạt chất của danh mục tương tác (ILIKE '%từ khoá%' trên số đăng ký / tên thuốc / hoạt chất,
-- 86 nghìn dòng): index trigram thay cho quét cả bảng. Chỉ thêm index, không đổi cột nên truy vấn của POS giữ nguyên.
-- Prisma không biểu diễn được index GIN trigram ở schema `extensions` nên chỉ có ở migration (như các index trigram khác của danh mục).
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

CREATE INDEX "national_drug_ddinter_mapping_registration_number_trgm_idx" ON "national_drug_ddinter_mapping" USING GIN ("registration_number" extensions.gin_trgm_ops);
CREATE INDEX "national_drug_ddinter_mapping_drug_name_trgm_idx" ON "national_drug_ddinter_mapping" USING GIN ("drug_name" extensions.gin_trgm_ops);
CREATE INDEX "national_drug_ddinter_mapping_ingredient_name_trgm_idx" ON "national_drug_ddinter_mapping" USING GIN ("ingredient_name" extensions.gin_trgm_ops);
