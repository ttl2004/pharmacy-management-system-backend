-- Cache tóm tắt sức khỏe khách hàng do AI tạo (một dòng mỗi khách). Viết tay.
-- Dữ liệu dẫn xuất nên xoá khách thì xoá cache theo (ON DELETE CASCADE).

-- CreateTable
CREATE TABLE "customer_health_summaries" (
    "customerId" UUID NOT NULL,
    "content" JSONB NOT NULL,
    "sourceHash" VARCHAR(64) NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "generatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customer_health_summaries_pkey" PRIMARY KEY ("customerId")
);

-- AddForeignKey
ALTER TABLE "customer_health_summaries" ADD CONSTRAINT "customer_health_summaries_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
