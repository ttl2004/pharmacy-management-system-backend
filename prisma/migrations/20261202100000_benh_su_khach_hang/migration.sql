-- Bệnh sử khách hàng (chỉ thêm mới) và nhãn "Mua cho" theo dòng đơn. Viết tay.
-- health_records không có isDeleted/updatedAt/updatedBy: ghi sai thì đánh dấu invalidated*, không sửa, không xoá.
-- Giới hạn độ dài: forWhom 50, content 4000 (kiểm ở tầng ứng dụng), invalidReason 300.

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN "forWhom" VARCHAR(50);

-- CreateTable
CREATE TABLE "health_records" (
    "id" UUID NOT NULL,
    "customerId" UUID,
    "orderId" UUID,
    "branchId" UUID NOT NULL,
    "forWhom" VARCHAR(50) NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,
    "invalidatedAt" TIMESTAMPTZ(3),
    "invalidatedBy" UUID,
    "invalidReason" VARCHAR(300),

    CONSTRAINT "health_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "health_records_customerId_createdAt_idx" ON "health_records"("customerId", "createdAt");
CREATE INDEX "health_records_orderId_idx" ON "health_records"("orderId");

-- AddForeignKey
ALTER TABLE "health_records" ADD CONSTRAINT "health_records_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "health_records" ADD CONSTRAINT "health_records_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "health_records" ADD CONSTRAINT "health_records_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "health_records" ADD CONSTRAINT "health_records_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "health_records" ADD CONSTRAINT "health_records_invalidatedBy_fkey" FOREIGN KEY ("invalidatedBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
