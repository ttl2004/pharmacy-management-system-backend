-- PHA-51: tài khoản nhận tiền (cấp chuỗi) và giao dịch ngân hàng nhận qua webhook.
CREATE TYPE "PaymentProvider" AS ENUM ('MANUAL', 'SEPAY', 'PAY2S');
CREATE TYPE "BankTransactionStatus" AS ENUM ('RECEIVED', 'MATCHED', 'UNMATCHED', 'RESOLVED');
CREATE TYPE "BankTransactionReason" AS ENUM (
  'NO_ORDER_CODE', 'ORDER_NOT_FOUND', 'AMOUNT_MISMATCH', 'ORDER_NOT_PENDING', 'ACCOUNT_MISMATCH', 'PAY_FAILED'
);

CREATE TABLE "payment_accounts" (
  "id" UUID NOT NULL,
  "isDeleted" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdBy" UUID,
  "updatedAt" TIMESTAMPTZ(3),
  "updatedBy" UUID,
  "bankCode" VARCHAR(20) NOT NULL,
  "bankName" VARCHAR(100) NOT NULL,
  "accountNumber" VARCHAR(19) NOT NULL,
  "accountHolder" VARCHAR(100) NOT NULL,
  "provider" "PaymentProvider" NOT NULL DEFAULT 'MANUAL',
  "webhookSecretHash" VARCHAR(64),
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "payment_accounts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "bank_transactions" (
  "id" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3),
  "accountId" UUID NOT NULL,
  "provider" "PaymentProvider" NOT NULL,
  "providerTxnId" VARCHAR(80) NOT NULL,
  "amount" BIGINT NOT NULL,
  "content" TEXT NOT NULL,
  "accountNumber" VARCHAR(50) NOT NULL,
  "transactedAt" TIMESTAMPTZ(3) NOT NULL,
  "raw" JSONB NOT NULL,
  "status" "BankTransactionStatus" NOT NULL DEFAULT 'RECEIVED',
  "reason" "BankTransactionReason",
  "reasonDetail" VARCHAR(500),
  "orderId" UUID,
  "resolvedAt" TIMESTAMPTZ(3),
  "resolvedBy" UUID,
  "resolveNote" VARCHAR(500),
  CONSTRAINT "bank_transactions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "bank_transactions_accountId_providerTxnId_key" ON "bank_transactions"("accountId", "providerTxnId");
CREATE INDEX "bank_transactions_status_createdAt_idx" ON "bank_transactions"("status", "createdAt");
CREATE INDEX "bank_transactions_orderId_idx" ON "bank_transactions"("orderId");

-- Viết tay: Prisma không khai được partial unique.
CREATE UNIQUE INDEX "bank_transactions_orderId_matched_key" ON "bank_transactions"("orderId") WHERE "status" = 'MATCHED';
CREATE UNIQUE INDEX "payment_accounts_bank_number_key" ON "payment_accounts"("bankCode", "accountNumber") WHERE "isDeleted" = false;

ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_accountId_fkey"
  FOREIGN KEY ("accountId") REFERENCES "payment_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
