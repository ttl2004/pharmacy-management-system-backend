-- CreateEnum
CREATE TYPE "DrugConflictStatus" AS ENUM ('PENDING', 'KEPT_LOCAL', 'TOOK_SOURCE', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "DrugSyncKind" AS ENUM ('FULL', 'INCREMENTAL', 'UNITS');

-- CreateEnum
CREATE TYPE "DrugSyncStatus" AS ENUM ('QUEUED', 'FETCHING', 'APPLYING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "NationalCatalogKind" AS ENUM ('DRUG_GROUP', 'COUNTRY', 'ROUTE');

-- CreateEnum
CREATE TYPE "DqgAccountKind" AS ENUM ('CHAIN', 'RETAIL');

-- CreateEnum
CREATE TYPE "DqgAccountStatus" AS ENUM ('ACTIVE', 'LOGIN_FAILED');

-- CreateEnum
CREATE TYPE "DqgSubmissionKind" AS ENUM ('STOCK_IN', 'STOCK_OUT', 'STOCK_TAKING');

-- CreateEnum
CREATE TYPE "DqgSubmissionStatus" AS ENUM ('PENDING', 'SENDING', 'ACCEPTED', 'COMPLETED', 'REJECTED', 'ERROR', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "drugs" ADD COLUMN     "oldRegistrationNumber" VARCHAR(50),
ADD COLUMN     "sourceHash" VARCHAR(64),
ADD COLUMN     "sourceSnapshot" JSONB,
ADD COLUMN     "specialControlType" SMALLINT NOT NULL DEFAULT 0,
ALTER COLUMN "manufacturerName" SET DATA TYPE TEXT;

-- Chuyển controlType (chữ) sang mã số: rỗng -> 0, "1".."6" -> số, chữ của thuốc MANUAL quy theo tên, không nhận ra -> 0.
UPDATE "drugs" SET "specialControlType" = CASE
  WHEN TRIM("controlType") IN ('1', '2', '3', '4', '5', '6') THEN TRIM("controlType")::smallint
  WHEN LOWER("controlType") LIKE '%nghiện%' THEN 1
  WHEN LOWER("controlType") LIKE '%hướng thần%' THEN 2
  WHEN LOWER("controlType") LIKE '%tiền chất%' THEN 3
  WHEN LOWER("controlType") LIKE '%độc%' THEN 4
  WHEN LOWER("controlType") LIKE '%cấm%' THEN 5
  WHEN LOWER("controlType") LIKE '%phóng xạ%' THEN 6
  ELSE 0
END
WHERE "controlType" IS NOT NULL;

ALTER TABLE "drugs" DROP COLUMN "controlType";

ALTER TABLE "drugs" ADD CONSTRAINT "drugs_specialControlType_check" CHECK ("specialControlType" BETWEEN 0 AND 6);

-- AlterTable
ALTER TABLE "product_units" ALTER COLUMN "nationalUnitCode" SET DATA TYPE VARCHAR(20);

-- AlterTable
ALTER TABLE "units" ADD COLUMN     "nationalUnitCode" VARCHAR(20);

-- CreateTable
CREATE TABLE "drug_field_conflicts" (
    "id" UUID NOT NULL,
    "drugId" UUID NOT NULL,
    "field" VARCHAR(50) NOT NULL,
    "localValue" TEXT,
    "sourceValue" TEXT,
    "status" "DrugConflictStatus" NOT NULL DEFAULT 'PENDING',
    "detectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "syncRunId" UUID,
    "resolvedAt" TIMESTAMPTZ(3),
    "resolvedBy" UUID,

    CONSTRAINT "drug_field_conflicts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drug_sync_runs" (
    "id" UUID NOT NULL,
    "kind" "DrugSyncKind" NOT NULL,
    "status" "DrugSyncStatus" NOT NULL DEFAULT 'QUEUED',
    "force" BOOLEAN NOT NULL DEFAULT false,
    "limit" INTEGER,
    "updatedFrom" TIMESTAMPTZ(3),
    "total" INTEGER NOT NULL DEFAULT 0,
    "pagesTotal" INTEGER NOT NULL DEFAULT 0,
    "pagesDone" INTEGER NOT NULL DEFAULT 0,
    "inserted" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "unchanged" INTEGER NOT NULL DEFAULT 0,
    "promoted" INTEGER NOT NULL DEFAULT 0,
    "conflicts" INTEGER NOT NULL DEFAULT 0,
    "deactivated" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),
    "heartbeatAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,

    CONSTRAINT "drug_sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drug_sync_items" (
    "runId" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "page" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "hash" VARCHAR(64) NOT NULL,

    CONSTRAINT "drug_sync_items_pkey" PRIMARY KEY ("runId","code")
);

-- CreateTable
CREATE TABLE "national_units" (
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "syncedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "national_units_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "national_catalogs" (
    "kind" "NationalCatalogKind" NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(250) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "syncedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "national_catalogs_pkey" PRIMARY KEY ("kind","code")
);

-- CreateTable
CREATE TABLE "drug_packagings" (
    "drugId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "nationalUnitCode" VARCHAR(20) NOT NULL,
    "gtin" VARCHAR(50),

    CONSTRAINT "drug_packagings_pkey" PRIMARY KEY ("drugId","position")
);

-- CreateTable
CREATE TABLE "dqg_accounts" (
    "id" UUID NOT NULL,
    "kind" "DqgAccountKind" NOT NULL,
    "username" VARCHAR(100) NOT NULL,
    "passwordEnc" BYTEA NOT NULL,
    "status" "DqgAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "lastLoginAt" TIMESTAMPTZ(3),
    "lastLoginError" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,
    "updatedAt" TIMESTAMPTZ(3),
    "updatedBy" UUID,

    CONSTRAINT "dqg_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "branch_dqg_connections" (
    "branchId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "connectionType" "DqgAccountKind" NOT NULL,
    "practiceLicenseCode" VARCHAR(50) NOT NULL,
    "storeId" VARCHAR(50),
    "connectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnectedAt" TIMESTAMPTZ(3),
    "openingSentAt" TIMESTAMPTZ(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,
    "updatedAt" TIMESTAMPTZ(3),
    "updatedBy" UUID,

    CONSTRAINT "branch_dqg_connections_pkey" PRIMARY KEY ("branchId")
);

-- CreateTable
CREATE TABLE "dqg_submissions" (
    "id" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "kind" "DqgSubmissionKind" NOT NULL,
    "reason" VARCHAR(20),
    "slot" VARCHAR(50) NOT NULL,
    "refType" "StockRefType",
    "refId" UUID,
    "referenceNumber" VARCHAR(50) NOT NULL,
    "payload" JSONB,
    "payloadHash" VARCHAR(64),
    "completedPayload" JSONB,
    "status" "DqgSubmissionStatus" NOT NULL DEFAULT 'PENDING',
    "transactionId" VARCHAR(100),
    "messages" JSONB,
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3),
    "lastPolledAt" TIMESTAMPTZ(3),
    "lastError" TEXT,
    "sentAt" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),
    "dirty" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dqg_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dqg_cursor" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "lastCreatedAt" TIMESTAMPTZ(3),
    "lastId" UUID,

    CONSTRAINT "dqg_cursor_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "drug_field_conflicts_drugId_field_status_idx" ON "drug_field_conflicts"("drugId", "field", "status");

-- CreateIndex
CREATE INDEX "drug_field_conflicts_status_detectedAt_idx" ON "drug_field_conflicts"("status", "detectedAt");

-- CreateIndex
CREATE INDEX "drug_field_conflicts_syncRunId_idx" ON "drug_field_conflicts"("syncRunId");

-- CreateIndex
CREATE INDEX "drug_sync_runs_status_idx" ON "drug_sync_runs"("status");

-- CreateIndex
CREATE INDEX "drug_sync_runs_createdAt_idx" ON "drug_sync_runs"("createdAt");

-- CreateIndex
CREATE INDEX "drug_sync_items_runId_page_idx" ON "drug_sync_items"("runId", "page");

-- CreateIndex
CREATE INDEX "drug_packagings_nationalUnitCode_idx" ON "drug_packagings"("nationalUnitCode");

-- CreateIndex
CREATE UNIQUE INDEX "dqg_accounts_username_key" ON "dqg_accounts"("username");

-- CreateIndex
CREATE INDEX "branch_dqg_connections_accountId_idx" ON "branch_dqg_connections"("accountId");

-- CreateIndex
CREATE INDEX "dqg_submissions_status_nextAttemptAt_idx" ON "dqg_submissions"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "dqg_submissions_branchId_refType_refId_idx" ON "dqg_submissions"("branchId", "refType", "refId");

-- CreateIndex
CREATE INDEX "dqg_submissions_createdAt_idx" ON "dqg_submissions"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "dqg_submissions_branchId_kind_referenceNumber_key" ON "dqg_submissions"("branchId", "kind", "referenceNumber");

-- CreateIndex
CREATE INDEX "units_nationalUnitCode_idx" ON "units"("nationalUnitCode");

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_nationalUnitCode_fkey" FOREIGN KEY ("nationalUnitCode") REFERENCES "national_units"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_nationalUnitCode_fkey" FOREIGN KEY ("nationalUnitCode") REFERENCES "national_units"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_field_conflicts" ADD CONSTRAINT "drug_field_conflicts_drugId_fkey" FOREIGN KEY ("drugId") REFERENCES "drugs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_field_conflicts" ADD CONSTRAINT "drug_field_conflicts_syncRunId_fkey" FOREIGN KEY ("syncRunId") REFERENCES "drug_sync_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_sync_items" ADD CONSTRAINT "drug_sync_items_runId_fkey" FOREIGN KEY ("runId") REFERENCES "drug_sync_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_packagings" ADD CONSTRAINT "drug_packagings_drugId_fkey" FOREIGN KEY ("drugId") REFERENCES "drugs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_packagings" ADD CONSTRAINT "drug_packagings_nationalUnitCode_fkey" FOREIGN KEY ("nationalUnitCode") REFERENCES "national_units"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_dqg_connections" ADD CONSTRAINT "branch_dqg_connections_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_dqg_connections" ADD CONSTRAINT "branch_dqg_connections_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "dqg_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dqg_submissions" ADD CONSTRAINT "dqg_submissions_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- drug:sync chỉ còn SUPER_ADMIN (bỏ qua kiểm quyền): gỡ khỏi ADMIN.
DELETE FROM "role_permissions"
WHERE "roleId" IN (SELECT "id" FROM "roles" WHERE "code" = 'ADMIN')
  AND "permissionId" IN (SELECT "id" FROM "permissions" WHERE "code" = 'drug:sync');
