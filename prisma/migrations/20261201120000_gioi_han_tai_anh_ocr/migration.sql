INSERT INTO "system_settings" ("key", "value", "type", "group", "metadata") VALUES
  ('ocr.upload.max_images', '20'::jsonb, 'integer', 'ocr', '{"description":"Số ảnh tờ HDSD tối đa mỗi lần tải"}'::jsonb),
  ('ocr.upload.max_image_mb', '5'::jsonb, 'integer', 'ocr', '{"description":"Dung lượng tối đa mỗi ảnh tờ HDSD","unit":"MiB"}'::jsonb)
ON CONFLICT ("key") DO NOTHING;
