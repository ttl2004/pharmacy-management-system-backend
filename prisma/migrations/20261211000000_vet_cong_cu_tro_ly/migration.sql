-- PHA-110: vết gọi công cụ của chatbot, chỉ ghi ở lượt super admin hỏi.
ALTER TABLE "assistant_messages" ADD COLUMN "debugTrace" JSONB;
