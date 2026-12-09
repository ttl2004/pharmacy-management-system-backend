-- POS chọn bảng giá theo từng dòng: dòng đơn lưu bảng đã cho giá (id + tên chụp lại). NULL = giá chung / đơn cũ.
-- Xoá bảng giá -> id về NULL, tên còn.
ALTER TABLE "order_items" ADD COLUMN "priceBookId" UUID;
ALTER TABLE "order_items" ADD COLUMN "priceBookName" VARCHAR(100);

CREATE INDEX "order_items_priceBookId_idx" ON "order_items"("priceBookId");

ALTER TABLE "order_items" ADD CONSTRAINT "order_items_priceBookId_fkey" FOREIGN KEY ("priceBookId") REFERENCES "price_books"("id") ON DELETE SET NULL ON UPDATE CASCADE;
