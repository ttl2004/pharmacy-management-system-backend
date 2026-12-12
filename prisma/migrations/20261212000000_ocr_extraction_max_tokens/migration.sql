-- Trần token của bước trích trường tờ HDSD. Chạy lại không ghi đè giá trị người vận hành đã sửa.
INSERT INTO "system_settings" ("key", "value", "type", "group", "metadata") VALUES
  ('ocr.extraction.max_tokens', '16000'::jsonb, 'integer', 'ocr', '{"description":"Số token tối đa của câu trả lời khi trích trường","unit":"token"}'::jsonb)
ON CONFLICT ("key") DO NOTHING;
