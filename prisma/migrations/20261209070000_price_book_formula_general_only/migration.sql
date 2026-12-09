-- Bảng giá: công thức chỉ còn "Giá chung ± x" (tính khi đọc, không điền giá vào price_book_items),
-- chính sách hàng ngoài bảng chỉ còn WARN | BLOCK.

-- (1) ALLOW -> WARN (mức ALLOW bị bỏ).
UPDATE "price_books" SET "outOfBookPolicy" = 'WARN' WHERE "outOfBookPolicy" = 'ALLOW';

-- (2) Bảng công thức theo giá chung: xoá các dòng giá bằng ĐÚNG giá công thức hiện tại để chúng đi theo giá chung.
-- Cùng quy tắc `computeFormulaPrice`: % -> gốc × (1 ± x/100), vnd -> gốc ± x; làm tròn đồng (ROUND), kẹp [0, int4 max].
DELETE FROM "price_book_items" i
USING "price_books" b, "product_units" pu
WHERE b."id" = i."priceBookId"
  AND pu."id" = i."productUnitId"
  AND b."formulaBase" = 'general'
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

-- (3) Bảng công thức theo giá gốc khác (giá vốn / giá nhập cuối / bảng khác): bỏ công thức, giữ dòng giá (thành giá nhập tay).
UPDATE "price_books"
SET "formulaBase" = NULL, "formulaOp" = NULL, "formulaAmount" = NULL, "formulaUnit" = NULL
WHERE "formulaBase" IS NOT NULL AND "formulaBase" <> 'general';

-- (4) Đổi enum: bỏ ALLOW, mặc định WARN.
ALTER TYPE "PriceBookPolicy" RENAME TO "PriceBookPolicy_old";
CREATE TYPE "PriceBookPolicy" AS ENUM ('WARN', 'BLOCK');
ALTER TABLE "price_books" ALTER COLUMN "outOfBookPolicy" DROP DEFAULT;
ALTER TABLE "price_books"
  ALTER COLUMN "outOfBookPolicy" TYPE "PriceBookPolicy" USING ("outOfBookPolicy"::text::"PriceBookPolicy");
ALTER TABLE "price_books" ALTER COLUMN "outOfBookPolicy" SET DEFAULT 'WARN';
DROP TYPE "PriceBookPolicy_old";
