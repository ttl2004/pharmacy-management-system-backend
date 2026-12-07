-- AlterEnum
ALTER TYPE "LeafletExtractionMethod" ADD VALUE 'IMPORTED_TEXT';

-- AlterTable: version nhập text hàng loạt không có bản nháp, rating và chỉ số máy.
-- CHECK "drug_leaflet_versions_rating_chk" vẫn đúng với rating NULL.
ALTER TABLE "drug_leaflet_versions"
  ALTER COLUMN "draftId" DROP NOT NULL,
  ALTER COLUMN "rating" DROP NOT NULL,
  ALTER COLUMN "textMetrics" DROP NOT NULL,
  ADD COLUMN "importSource" VARCHAR(500);
