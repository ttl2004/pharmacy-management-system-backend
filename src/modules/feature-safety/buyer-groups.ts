/*
 * Xét hai hàng hoá trong giỏ có thể cùng một người dùng hay không, dựa trên nhãn "Mua cho" của từng dòng.
 * Chỉ khi CẢ HAI hàng đã gán hết và không trùng tên nào thì cặp mới là "nguy cơ" (không chặn bán).
 */

/** Một dòng giỏ / đơn: hàng hoá + người mua cho (tên thật ở đơn đã lưu, mã nhóm ẩn danh ở route công khai). */
export interface CartBuyerLine {
  productId: string;
  forWhom?: string | null;
}

/** Hàng hoá → người mua của từng dòng; `null` = dòng chưa gán. */
export function buyersByProduct(lines: CartBuyerLine[]): Map<string, (string | null)[]> {
  const buyers = new Map<string, (string | null)[]>();
  for (const line of lines) {
    const list = buyers.get(line.productId) ?? [];
    list.push(line.forWhom?.trim().toLowerCase() || null);
    buyers.set(line.productId, list);
  }
  return buyers;
}

/** Hàng không có thông tin dòng hoặc còn dòng chưa gán → coi như có thể cùng người (an toàn). */
export function sharesBuyer(a: string, b: string, buyers: Map<string, (string | null)[]>): boolean {
  const left = buyers.get(a);
  const right = buyers.get(b);
  if (!left || !right) return true;
  if (left.includes(null) || right.includes(null)) return true;
  return left.some((name) => right.includes(name));
}
