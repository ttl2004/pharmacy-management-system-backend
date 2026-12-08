-- PHA-101: QR hướng dẫn dùng thuốc trên hoá đơn - bản nhân viên đã duyệt + token công khai.
ALTER TABLE "orders"
  ADD COLUMN "guidancePublicToken" UUID,
  ADD COLUMN "guidanceContent" JSONB,
  ADD COLUMN "guidanceQrEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "guidanceReviewedAt" TIMESTAMPTZ(3),
  ADD COLUMN "guidanceReviewedById" UUID;

CREATE UNIQUE INDEX "orders_guidancePublicToken_key" ON "orders"("guidancePublicToken");
