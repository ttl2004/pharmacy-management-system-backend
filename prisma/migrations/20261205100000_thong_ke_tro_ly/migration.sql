-- Token và chi phí từng lời gọi mô hình của trợ lý thuốc, cho trang thống kê chatbot (PHA-68). Chỉ thêm mới.

CREATE TYPE "AssistantUsageKind" AS ENUM ('LLM', 'EMBEDDING');

CREATE TABLE "assistant_usages" (
    "id" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "kind" "AssistantUsageKind" NOT NULL,
    "model" VARCHAR(200) NOT NULL,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "costUsd" DECIMAL(18,10),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_usages_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "assistant_usages_createdAt_idx" ON "assistant_usages"("createdAt");
CREATE INDEX "assistant_usages_messageId_idx" ON "assistant_usages"("messageId");
CREATE INDEX "assistant_messages_createdAt_idx" ON "assistant_messages"("createdAt");

ALTER TABLE "assistant_usages" ADD CONSTRAINT "assistant_usages_messageId_fkey"
    FOREIGN KEY ("messageId") REFERENCES "assistant_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
