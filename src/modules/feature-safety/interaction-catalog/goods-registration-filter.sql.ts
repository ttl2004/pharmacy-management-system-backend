import { Prisma } from '@prisma/client';

/**
 * Điều kiện "hàng hoá được tính" khi tra danh mục tương tác: hàng loại thuốc, đang hoạt động, chưa xoá (dùng với bí danh
 * `p` = products, `d` = drugs).
 */
export const countedGoodsCondition = Prisma.sql`p."isDeleted" = false AND p.type = 'DRUG' AND p.status = 'ACTIVE'`;

/** Số đăng ký của thuốc trong danh mục, cắt khoảng trắng giống phần kiểm tra giỏ hàng ở POS. */
export const trimmedRegistrationNumber = Prisma.sql`btrim(d."registrationNumber", E' \\t\\n\\r\\f\\v')`;

/** Subquery: số đăng ký của mọi hàng hoá được tính. */
export const goodsRegistrationNumbers = Prisma.sql`
  SELECT ${trimmedRegistrationNumber}
  FROM products p JOIN drugs d ON d.id = p."drugId"
  WHERE ${countedGoodsCondition} AND d."registrationNumber" IS NOT NULL`;
