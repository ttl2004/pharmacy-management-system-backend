-- Phiên bản corpus RAG đã dùng cho mỗi câu trả lời của trợ lý.
ALTER TABLE "assistant_messages" ADD COLUMN "corpusVersion" VARCHAR(32);
