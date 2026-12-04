-- Tờ HDSD: lưu file gốc, text raw, bản duyệt theo version và kết quả đánh giá (PHA-59).

ALTER TYPE "DrugLeafletDraftStatus" ADD VALUE IF NOT EXISTS 'APPROVED' BEFORE 'SAVED';

CREATE TYPE "LeafletFileKind" AS ENUM ('IMAGES', 'PDF', 'DOCX');
CREATE TYPE "LeafletExtractionMethod" AS ENUM ('IMAGE_OCR', 'PDF_TEXT', 'PDF_OCR', 'PDF_MIXED', 'DOCX_TEXT');
CREATE TYPE "LeafletFieldStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');
CREATE TYPE "LeafletErrorTag" AS ENUM (
    'MISSING_DIACRITICS', 'WRONG_NUMBERS', 'WRONG_READING_ORDER', 'MISSING_CONTENT', 'EXTRA_CONTENT', 'OTHER'
);

ALTER TABLE "drug_leaflet_drafts"
    ALTER COLUMN "extractionId" DROP NOT NULL,
    ADD COLUMN "fileKind" "LeafletFileKind" NOT NULL DEFAULT 'IMAGES',
    ADD COLUMN "files" JSONB NOT NULL DEFAULT '[]',
    ADD COLUMN "method" "LeafletExtractionMethod",
    ADD COLUMN "engine" VARCHAR(30),
    ADD COLUMN "pages" JSONB,
    ADD COLUMN "machineText" TEXT,
    ADD COLUMN "rawText" TEXT,
    ADD COLUMN "editedText" TEXT,
    ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "targetDrugId" UUID,
    ADD COLUMN "fieldExtractionId" VARCHAR(64),
    ADD COLUMN "fieldStatus" "LeafletFieldStatus",
    ADD COLUMN "fieldError" TEXT;

CREATE TABLE "drug_leaflet_versions" (
    "id" UUID NOT NULL,
    "draftId" UUID NOT NULL,
    "drugId" UUID,
    "version" INTEGER,
    "fileKind" "LeafletFileKind" NOT NULL,
    "files" JSONB NOT NULL,
    "method" "LeafletExtractionMethod",
    "engine" VARCHAR(30),
    "pages" JSONB,
    "machineText" TEXT NOT NULL,
    "rawText" TEXT NOT NULL,
    "approvedText" TEXT NOT NULL,
    "textMetrics" JSONB NOT NULL,
    "rating" SMALLINT NOT NULL,
    "errorTags" "LeafletErrorTag"[] DEFAULT ARRAY[]::"LeafletErrorTag"[],
    "note" TEXT,
    "extractedFields" JSONB,
    "finalFields" JSONB,
    "fieldDiff" JSONB,
    "approvedBy" UUID NOT NULL,
    "approvedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attachedBy" UUID,
    "attachedAt" TIMESTAMPTZ(3),

    CONSTRAINT "drug_leaflet_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "drug_leaflet_versions_rating_chk" CHECK ("rating" BETWEEN 1 AND 5)
);

CREATE UNIQUE INDEX "drug_leaflet_versions_drugId_version_key" ON "drug_leaflet_versions"("drugId", "version");
CREATE INDEX "drug_leaflet_versions_draftId_idx" ON "drug_leaflet_versions"("draftId");

ALTER TABLE "drug_leaflet_versions" ADD CONSTRAINT "drug_leaflet_versions_draftId_fkey"
    FOREIGN KEY ("draftId") REFERENCES "drug_leaflet_drafts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "drug_leaflet_versions" ADD CONSTRAINT "drug_leaflet_versions_drugId_fkey"
    FOREIGN KEY ("drugId") REFERENCES "drugs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "system_settings" ("key", "value", "type", "group", "metadata") VALUES
  ('ocr.upload.max_document_mb', '20'::jsonb, 'integer', 'ocr', '{"description":"Dung lượng tối đa tài liệu HDSD (PDF/DOCX)","unit":"MiB"}'::jsonb),
  ('ocr.upload.max_pdf_pages', '30'::jsonb, 'integer', 'ocr', '{"description":"Số trang tối đa của một PDF tờ HDSD"}'::jsonb)
ON CONFLICT ("key") DO NOTHING;
