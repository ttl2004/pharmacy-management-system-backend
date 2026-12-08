-- Chi phí AI cho OCR: một dòng cho mỗi lượt OCR / lời gọi LLM, và quỹ 1.000 ảnh Vision miễn phí mỗi tháng.
CREATE TYPE "OcrUsageKind" AS ENUM ('OCR', 'LLM');
CREATE TYPE "OcrUsageStatus" AS ENUM ('PENDING', 'RECORDED');

CREATE TABLE "ocr_usages" (
    "id" UUID NOT NULL,
    "extractionId" VARCHAR(64),
    "draftId" UUID,
    "userId" UUID NOT NULL,
    "kind" "OcrUsageKind" NOT NULL,
    "status" "OcrUsageStatus" NOT NULL DEFAULT 'PENDING',
    "engine" VARCHAR(30),
    "model" VARCHAR(200),
    "images" INTEGER NOT NULL DEFAULT 0,
    "freeImages" INTEGER NOT NULL DEFAULT 0,
    "paidImages" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DECIMAL(18,10),
    "unitPriceUsd" DECIMAL(18,10),
    "quotaMonth" VARCHAR(7),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ocr_usages_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vision_quota_months" (
    "month" VARCHAR(7) NOT NULL,
    "freeLimit" INTEGER NOT NULL DEFAULT 1000,
    "usedImages" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "updatedBy" UUID,

    CONSTRAINT "vision_quota_months_pkey" PRIMARY KEY ("month")
);

CREATE INDEX "ocr_usages_createdAt_idx" ON "ocr_usages"("createdAt");
CREATE INDEX "ocr_usages_userId_createdAt_idx" ON "ocr_usages"("userId", "createdAt");
CREATE INDEX "ocr_usages_draftId_idx" ON "ocr_usages"("draftId");
CREATE UNIQUE INDEX "ocr_usages_extractionId_kind_key" ON "ocr_usages"("extractionId", "kind");

-- Hai khóa cấu hình mới; chạy trước seed:system-settings cũng không lỗi.
INSERT INTO "system_settings" ("key", "value", "type", "group", "metadata") VALUES
  ('ocr.vision.price_per_1000_usd', '1.5'::jsonb, 'number', 'ocr',
   '{"description":"Đơn giá Google Cloud Vision","unit":"USD / 1.000 ảnh"}'::jsonb),
  ('ocr.vision.free_images_per_month', '1000'::jsonb, 'integer', 'ocr',
   '{"description":"Số ảnh Google Cloud Vision miễn phí mỗi tháng của cả hệ thống"}'::jsonb)
ON CONFLICT ("key") DO NOTHING;

-- Chuyển cấu hình trích xuất cũ sang OpenRouter. Chỉ đổi khi đang là DeepSeek mặc định, không đè cấu hình tự sửa.
-- Xóa API key cũ để không gửi nhầm khóa DeepSeek sang OpenRouter; người vận hành nhập lại key OpenRouter trong Cài đặt.
DO $$
DECLARE
    switched boolean;
BEGIN
    SELECT ("value" = '"deepseek"'::jsonb) INTO switched
    FROM "system_settings" WHERE "key" = 'ocr.extraction.provider';

    IF switched THEN
        UPDATE "system_settings" SET "value" = '"openrouter"'::jsonb
        WHERE "key" = 'ocr.extraction.provider';
        UPDATE "system_settings" SET "value" = '"https://openrouter.ai/api/v1"'::jsonb
        WHERE "key" = 'ocr.extraction.base_url' AND "value" = '"https://api.deepseek.com"'::jsonb;
        UPDATE "system_settings" SET "value" = '"deepseek/deepseek-v4-flash"'::jsonb
        WHERE "key" = 'ocr.extraction.model' AND "value" = '"deepseek-chat"'::jsonb;
        UPDATE "system_settings" SET "value" = 'null'::jsonb
        WHERE "key" = 'ocr.extraction.api_key' AND "value" <> 'null'::jsonb;
    END IF;
END $$;
