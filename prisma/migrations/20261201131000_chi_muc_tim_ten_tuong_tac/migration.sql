-- Tìm theo tên hoạt chất ở danh mục tương tác (ILIKE '%từ khoá%') trên 235 nghìn cặp: index trigram thay cho quét cả bảng.
-- Prisma không biểu diễn được index GIN trigram nên chỉ có ở migration (như các index trigram khác của dự án).
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

CREATE INDEX "ddinter_interactions_final_Drug_A_trgm_idx" ON "ddinter_interactions_final" USING GIN ("Drug_A" extensions.gin_trgm_ops);
CREATE INDEX "ddinter_interactions_final_Drug_B_trgm_idx" ON "ddinter_interactions_final" USING GIN ("Drug_B" extensions.gin_trgm_ops);
