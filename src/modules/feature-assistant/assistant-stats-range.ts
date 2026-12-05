import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { addDaysToDateOnly, daysBetweenDateOnly, vietnamDayStartUtc } from 'src/common/utils/date-only.util';

export const ASSISTANT_STATS_MAX_DAYS = 366;

/** Khoảng ngày giờ VN, tính cả hai đầu, quy ra mốc UTC `[start, end)` để lọc `createdAt`. */
export function assistantStatsRange(from: string, to: string): { start: Date; end: Date } {
  if (from > to) {
    throw new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message: 'from phải trước hoặc bằng to' });
  }
  if (daysBetweenDateOnly(from, to) + 1 > ASSISTANT_STATS_MAX_DAYS) {
    throw new ErrorException({
      code: ErrorCode.HTTP_BAD_REQUEST,
      message: `Khoảng thống kê tối đa ${ASSISTANT_STATS_MAX_DAYS} ngày`,
    });
  }
  return { start: vietnamDayStartUtc(from), end: vietnamDayStartUtc(addDaysToDateOnly(to, 1)) };
}
