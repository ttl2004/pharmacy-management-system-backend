-- Tra thuốc - thuốc (PHA-50): từ mã hoạt chất ra thuốc, và tra cặp hoạt chất theo chiều B (đã có index (A, B)).
-- Chỉ thêm index, không đổi cột nên truy vấn của POS giữ nguyên.
CREATE INDEX "national_drug_ddinter_mapping_ddinter_id_idx" ON "national_drug_ddinter_mapping"("ddinter_id");
CREATE INDEX "ddinter_interactions_final_DDInterID_B_idx" ON "ddinter_interactions_final"("DDInterID_B");
