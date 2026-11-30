-- Đơn vị quốc gia của đợt đồng bộ đơn vị được tự ghép theo tên hay tự tạo đơn vị nội bộ.
CREATE TYPE "DrugSyncUnitMapping" AS ENUM ('LINKED', 'CREATED');

ALTER TABLE "drug_sync_run_items" ADD COLUMN "unitMapping" "DrugSyncUnitMapping";

-- Lọc danh sách đơn vị của đợt theo nguồn ghép.
CREATE INDEX "drug_sync_run_items_runId_unitMapping_id_idx" ON "drug_sync_run_items"("runId", "unitMapping", "id");
