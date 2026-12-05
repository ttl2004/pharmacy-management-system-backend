-- Lịch sử trò chuyện với trợ lý thuốc, đánh giá câu trả lời, xoá mềm (PHA-67). Chỉ thêm mới.

CREATE TYPE "AssistantMessageRole" AS ENUM ('USER', 'ASSISTANT');
CREATE TYPE "AssistantMessageStatus" AS ENUM ('STREAMING', 'DONE', 'STOPPED', 'ERROR');
CREATE TYPE "AssistantMessageRating" AS ENUM ('UP', 'DOWN');

CREATE TABLE "assistant_conversations" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "assistant_conversations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "assistant_messages" (
    "id" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "seq" SERIAL NOT NULL,
    "role" "AssistantMessageRole" NOT NULL,
    "content" TEXT NOT NULL DEFAULT '',
    "status" "AssistantMessageStatus",
    "error" VARCHAR(300),
    "sources" JSONB,
    "rating" "AssistantMessageRating",
    "ratedAt" TIMESTAMPTZ(3),
    "ragAnswerId" VARCHAR(200),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_messages_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "assistant_conversations_userId_isDeleted_updatedAt_idx"
    ON "assistant_conversations"("userId", "isDeleted", "updatedAt");
CREATE INDEX "assistant_messages_conversationId_seq_idx" ON "assistant_messages"("conversationId", "seq");

ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "assistant_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
