-- CreateEnum
CREATE TYPE "DrugSyncItemEntity" AS ENUM ('DRUG', 'UNIT');

-- CreateEnum
CREATE TYPE "DrugSyncItemAction" AS ENUM ('INSERTED', 'UPDATED', 'PROMOTED', 'UNCHANGED', 'DEACTIVATED');

-- AlterEnum
ALTER TYPE "DrugSyncStatus" ADD VALUE 'PAUSED';

-- AlterTable
ALTER TABLE "drug_sync_runs" ADD COLUMN     "applyCursor" VARCHAR(50),
ADD COLUMN     "conflictsAutoClosed" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "conflictsCarried" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "conflictsNew" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "parentRunId" UUID,
ADD COLUMN     "pausedAt" TIMESTAMPTZ(3),
ADD COLUMN     "resumeStatus" "DrugSyncStatus",
ADD COLUMN     "unitsCreated" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "unitsLinked" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "drug_sync_run_items" (
    "id" BIGSERIAL NOT NULL,
    "runId" UUID NOT NULL,
    "entity" "DrugSyncItemEntity" NOT NULL,
    "action" "DrugSyncItemAction" NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "drugId" UUID,
    "changedFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "conflictCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "drug_sync_run_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drug_sync_run_conflicts" (
    "runId" UUID NOT NULL,
    "conflictId" UUID NOT NULL,
    "isNew" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "drug_sync_run_conflicts_pkey" PRIMARY KEY ("runId","conflictId")
);

-- CreateIndex
CREATE INDEX "drug_sync_run_items_runId_action_id_idx" ON "drug_sync_run_items"("runId", "action", "id");

-- CreateIndex
CREATE INDEX "drug_sync_run_items_runId_id_idx" ON "drug_sync_run_items"("runId", "id");

-- CreateIndex
CREATE INDEX "drug_sync_run_conflicts_conflictId_idx" ON "drug_sync_run_conflicts"("conflictId");

-- CreateIndex
CREATE INDEX "drug_sync_runs_parentRunId_idx" ON "drug_sync_runs"("parentRunId");

-- AddForeignKey
ALTER TABLE "drug_sync_runs" ADD CONSTRAINT "drug_sync_runs_parentRunId_fkey" FOREIGN KEY ("parentRunId") REFERENCES "drug_sync_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_sync_run_items" ADD CONSTRAINT "drug_sync_run_items_runId_fkey" FOREIGN KEY ("runId") REFERENCES "drug_sync_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_sync_run_items" ADD CONSTRAINT "drug_sync_run_items_drugId_fkey" FOREIGN KEY ("drugId") REFERENCES "drugs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_sync_run_conflicts" ADD CONSTRAINT "drug_sync_run_conflicts_runId_fkey" FOREIGN KEY ("runId") REFERENCES "drug_sync_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_sync_run_conflicts" ADD CONSTRAINT "drug_sync_run_conflicts_conflictId_fkey" FOREIGN KEY ("conflictId") REFERENCES "drug_field_conflicts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Chuyển dữ liệu cũ: xung đột đã gắn đợt => bảng chụp của đợt đó (isNew = true).
INSERT INTO "drug_sync_run_conflicts" ("runId", "conflictId", "isNew")
SELECT "syncRunId", "id", true FROM "drug_field_conflicts" WHERE "syncRunId" IS NOT NULL
ON CONFLICT DO NOTHING;

-- Xung đột PENDING chưa gắn đợt => gắn vào đợt thuốc mới nhất (nếu có), isNew = false.
INSERT INTO "drug_sync_run_conflicts" ("runId", "conflictId", "isNew")
SELECT r."id", c."id", false
FROM "drug_field_conflicts" c
CROSS JOIN (
  SELECT "id" FROM "drug_sync_runs"
  WHERE "kind" IN ('FULL', 'INCREMENTAL') AND "parentRunId" IS NULL
  ORDER BY "createdAt" DESC LIMIT 1
) r
WHERE c."status" = 'PENDING' AND c."syncRunId" IS NULL
ON CONFLICT DO NOTHING;
