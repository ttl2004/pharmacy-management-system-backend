-- Lọc theo mức độ ở danh mục tương tác (kèm ORDER BY InteractionID): tránh quét 235 nghìn dòng mỗi lần đổi trang.
CREATE INDEX "ddinter_interactions_final_Level_InteractionID_idx" ON "ddinter_interactions_final"("Level", "InteractionID");
