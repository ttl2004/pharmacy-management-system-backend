import { createHash, timingSafeEqual } from 'node:crypto';

/** Khoá webhook chỉ cần so khớp nên chỉ lưu SHA-256, không lưu khoá gốc. */
export function hashSecret(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

/** So khớp timing-safe trên hash (hai chuỗi hex cùng 64 ký tự). */
export function secretMatches(raw: string, hash: string): boolean {
  const left = Buffer.from(hashSecret(raw), 'hex');
  const right = Buffer.from(hash, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}
