INSERT INTO "system_settings" ("key", "value", "type", "group", "metadata") VALUES
  ('ocr.upload.max_import_leaflets', '20'::jsonb, 'integer', 'ocr', '{"description":"Số thuốc tối đa mỗi lần nhập HDSD hàng loạt"}'::jsonb),
  ('ocr.upload.max_import_mb', '100'::jsonb, 'integer', 'ocr', '{"description":"Dung lượng tối đa file nhập HDSD hàng loạt","unit":"MiB"}'::jsonb)
ON CONFLICT ("key") DO NOTHING;
