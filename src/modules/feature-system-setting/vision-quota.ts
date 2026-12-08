import type { OcrVisionQuotaResponse } from './dtos/ocr-settings.response';

/**
 * Tháng tính quota Vision theo giờ Việt Nam (YYYY-MM). Google có thể reset theo múi giờ tài khoản billing nên số liệu
 * chỉ là ước tính ở vài giờ đầu tháng.
 */
export function vietnamMonthKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  return `${year}-${month}`;
}

export function visionQuotaView(
  month: string,
  freeLimit: number,
  usedImages: number,
): OcrVisionQuotaResponse {
  return {
    month,
    freeLimit,
    usedImages,
    remainingFree: Math.max(0, freeLimit - usedImages),
  };
}
