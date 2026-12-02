-- Module khách hàng: tách khách khỏi bảng users thành pool chung toàn chuỗi (customers),
-- thêm customer_branches (khách thấy ở chi nhánh nào), customer_groups, customer_addresses,
-- rồi trỏ lại orders.customerId sang customers. Viết tay; các lệnh chuyển dữ liệu chạy lại an toàn.

-- 1. Enum, bảng, sequence

-- CreateEnum
CREATE TYPE "CustomerType" AS ENUM ('INDIVIDUAL', 'COMPANY');

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,
    "updatedAt" TIMESTAMPTZ(3),
    "updatedBy" UUID,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "phone" VARCHAR(15) NOT NULL,
    "email" VARCHAR(150),
    "birthday" DATE,
    "gender" "Gender",
    "address" TEXT,
    "ward" VARCHAR(100),
    "province" VARCHAR(100),
    "type" "CustomerType" NOT NULL DEFAULT 'INDIVIDUAL',
    "companyName" VARCHAR(200),
    "taxCode" VARCHAR(20),
    "idNumber" VARCHAR(20),
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "userId" UUID,
    "healthConsentAt" TIMESTAMPTZ(3),
    "healthConsentBy" UUID,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_branches" (
    "customerId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "firstSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "groupId" UUID,
    "note" TEXT,
    "noteUpdatedAt" TIMESTAMPTZ(3),
    "noteUpdatedBy" UUID,

    CONSTRAINT "customer_branches_pkey" PRIMARY KEY ("customerId","branchId")
);

-- CreateTable
CREATE TABLE "customer_groups" (
    "id" UUID NOT NULL,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,
    "updatedAt" TIMESTAMPTZ(3),
    "updatedBy" UUID,
    "branchId" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "note" VARCHAR(500),

    CONSTRAINT "customer_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_addresses" (
    "id" UUID NOT NULL,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,
    "updatedAt" TIMESTAMPTZ(3),
    "updatedBy" UUID,
    "customerId" UUID NOT NULL,
    "label" VARCHAR(100) NOT NULL DEFAULT '',
    "receiverName" VARCHAR(100) NOT NULL DEFAULT '',
    "phone" VARCHAR(20) NOT NULL DEFAULT '',
    "address" VARCHAR(300) NOT NULL,
    "province" VARCHAR(100) NOT NULL,
    "ward" VARCHAR(100) NOT NULL DEFAULT '',

    CONSTRAINT "customer_addresses_pkey" PRIMARY KEY ("id")
);

-- Mã khách tự sinh dạng KH + 6 chữ số (KH000123).
CREATE SEQUENCE IF NOT EXISTS "customer_code_seq";

-- CreateIndex
CREATE UNIQUE INDEX "customers_code_key" ON "customers"("code");
CREATE UNIQUE INDEX "customers_phone_key" ON "customers"("phone");
CREATE UNIQUE INDEX "customers_userId_key" ON "customers"("userId");
CREATE INDEX "customers_status_idx" ON "customers"("status");
CREATE INDEX "customer_branches_branchId_firstSeenAt_idx" ON "customer_branches"("branchId", "firstSeenAt");
CREATE INDEX "customer_branches_groupId_idx" ON "customer_branches"("groupId");
CREATE UNIQUE INDEX "customer_groups_branchId_name_key" ON "customer_groups"("branchId", "name");
CREATE INDEX "customer_addresses_customerId_idx" ON "customer_addresses"("customerId");

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customers" ADD CONSTRAINT "customers_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customers" ADD CONSTRAINT "customers_updatedBy_fkey" FOREIGN KEY ("updatedBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customers" ADD CONSTRAINT "customers_healthConsentBy_fkey" FOREIGN KEY ("healthConsentBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_branches" ADD CONSTRAINT "customer_branches_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_branches" ADD CONSTRAINT "customer_branches_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_branches" ADD CONSTRAINT "customer_branches_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "customer_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "customer_groups" ADD CONSTRAINT "customer_groups_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_groups" ADD CONSTRAINT "customer_groups_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_groups" ADD CONSTRAINT "customer_groups_updatedBy_fkey" FOREIGN KEY ("updatedBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_updatedBy_fkey" FOREIGN KEY ("updatedBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 2. Chuyển khách cũ từ users sang customers, GIỮ NGUYÊN id để orders.customerId không phải đổi giá trị.
-- Nguồn: user có role CUSTOMER, hoặc user được orders.customerId tham chiếu (khách tạo ngầm ở POS có thể mang role khác).
-- Mã KH sinh từ sequence theo thứ tự createdAt; chỉ cấp số cho dòng chưa có (NOT EXISTS) để chạy lại không đốt số.
-- phoneNumber NULL: customers.phone là NOT NULL + duy nhất, nên dùng phone giả 'legacy-' + 8 ký tự đầu của id
-- (vừa đủ 15 ký tự). Dự kiến 0 dòng vì luồng POS luôn tạo khách kèm SĐT; nhân viên sửa lại SĐT thật sau.
-- Trùng SĐT giữa các dòng được loại trừ sẵn vì users.phoneNumber là UNIQUE.
INSERT INTO "customers" (
    "id", "code", "name", "phone", "email", "birthday", "gender", "address", "status",
    "userId", "isDeleted", "createdAt", "createdBy", "updatedAt", "updatedBy"
)
SELECT
    s."id",
    'KH' || lpad(nextval('customer_code_seq')::text, 6, '0'),
    s."fullName",
    COALESCE(s."phoneNumber", 'legacy-' || left(s."id"::text, 8)),
    s."email",
    s."dateOfBirth",
    s."gender",
    s."address",
    -- Khách cũ đã xoá mềm nhưng còn giữ SĐT: chuyển thành NGỪNG HOẠT ĐỘNG (isDeleted = false) thay vì giữ cờ xoá,
    -- vì SĐT của dòng isDeleted = true không bán/tra cứu/tạo lại được và không có API khôi phục (ngõ cụt vĩnh viễn).
    -- Quản lý bật lại được bằng customer:manage. Dòng xoá mềm không có SĐT (đã nhả SĐT) vẫn giữ isDeleted = true.
    CASE WHEN s."status" = 'ACTIVE' AND NOT (s."isDeleted" AND s."phoneNumber" IS NOT NULL) THEN 'ACTIVE' ELSE 'INACTIVE' END::"RecordStatus",
    CASE WHEN EXISTS (SELECT 1 FROM "auths" a WHERE a."userId" = s."id") THEN s."id" ELSE NULL END,
    s."isDeleted" AND s."phoneNumber" IS NULL,
    s."createdAt",
    s."createdBy",
    s."updatedAt",
    s."updatedBy"
FROM (
    SELECT u.*
    FROM "users" u
    WHERE (
            u."roleId" IN (SELECT r."id" FROM "roles" r WHERE r."code" = 'CUSTOMER')
            OR u."id" IN (SELECT o."customerId" FROM "orders" o WHERE o."customerId" IS NOT NULL)
          )
      AND NOT EXISTS (SELECT 1 FROM "customers" c WHERE c."id" = u."id")
    ORDER BY u."createdAt", u."id"
) s
ON CONFLICT ("id") DO NOTHING;

-- 3. Mỗi cặp (khách, chi nhánh) đã có đơn thì khách hiện ở chi nhánh đó, firstSeenAt = đơn đầu tiên.
INSERT INTO "customer_branches" ("customerId", "branchId", "firstSeenAt")
SELECT o."customerId", o."branchId", min(o."createdAt")
FROM "orders" o
WHERE o."customerId" IS NOT NULL
GROUP BY o."customerId", o."branchId"
ON CONFLICT DO NOTHING;

-- 4. Trỏ lại orders.customerId từ users sang customers (id giữ nguyên nên mọi giá trị cũ vẫn hợp lệ).
ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "orders_customerId_fkey";
ALTER TABLE "orders" ADD CONSTRAINT "orders_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
