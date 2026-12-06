-- Kết quả công cụ AI đã gọi trong một câu trả lời của trợ lý.
ALTER TABLE "assistant_messages" ADD COLUMN "toolResults" JSONB;
