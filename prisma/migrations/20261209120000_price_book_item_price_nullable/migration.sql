-- Bảng giá mô hình B: price_book_items.price NULL = "theo công thức" (Giá chung ± x, tính khi đọc); số = nhập tay;
-- không có dòng = không có trong bảng. CHECK "price" >= 0 giữ nguyên (NULL vẫn hợp lệ).
ALTER TABLE "price_book_items" ALTER COLUMN "price" DROP NOT NULL;

-- Công thức giá dùng chung cho cả 2 bước, cùng quy tắc `computeFormulaPrice`: % -> gốc × (1 ± x/100), vnd -> gốc ± x;
-- làm tròn đồng (ROUND), kẹp [0, int4 max].

-- (1) Bảng công thức theo giá chung: dòng đang có mà bằng ĐÚNG giá công thức -> NULL (đi theo công thức).
UPDATE "price_book_items" i
SET "price" = NULL
FROM "price_books" b, "product_units" pu
WHERE b."id" = i."priceBookId"
  AND pu."id" = i."productUnitId"
  AND b."formulaBase" = 'general'
  AND b."formulaAmount" IS NOT NULL
  AND i."price" = LEAST(
    2147483647,
    GREATEST(
      0,
      ROUND(
        CASE WHEN b."formulaOp" = '+' THEN 1 ELSE -1 END
        * CASE WHEN b."formulaUnit" = '%' THEN pu."salePrice"::numeric * b."formulaAmount" / 100 ELSE b."formulaAmount" END
        + pu."salePrice"::numeric
      )
    )
  )::int;

-- (2) Bảng công thức theo giá chung: mọi đơn vị đang bán chưa có dòng được thêm dòng price NULL
-- (giữ nguyên hành vi hiện tại: bảng áp cho toàn bộ hàng đang bán). Bảng không công thức: giữ nguyên.
INSERT INTO "price_book_items" ("priceBookId", "productUnitId", "price")
SELECT b."id", pu."id", NULL
FROM "price_books" b
CROSS JOIN "product_units" pu
JOIN "products" p ON p."id" = pu."productId"
WHERE b."formulaBase" = 'general'
  AND b."formulaAmount" IS NOT NULL
  AND pu."isDeleted" = false AND pu."status" = 'ACTIVE'
  AND p."isDeleted" = false AND p."status" = 'ACTIVE'
  AND NOT EXISTS (
    SELECT 1 FROM "price_book_items" i WHERE i."priceBookId" = b."id" AND i."productUnitId" = pu."id"
  );
