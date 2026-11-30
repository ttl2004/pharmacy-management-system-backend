import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsNumber, IsUrl, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import {
  DQG_SOURCE_URL_MAX_LENGTH,
  DQG_SYNC_CONCURRENCY_MAX,
  DQG_SYNC_CONCURRENCY_MIN,
  DQG_SYNC_RETENTION_DAYS_MAX,
  DQG_SYNC_RETENTION_DAYS_MIN,
  DQG_SYNC_RPS_MAX,
  DQG_SYNC_RPS_MIN,
} from 'src/providers/csdl-duoc/dqg-setting-fields';

/** Không nhận `null`: chỉ bỏ qua kiểm tra khi trường không được gửi. */
const Omittable = () => ValidateIf((_object: unknown, value: unknown) => value !== undefined);

/** Body `PATCH /system-settings/dqg`: gửi trường nào cập nhật trường đó. Không có khoá bí mật, không có cron. */
export class UpdateDqgSettingsRequest {
  @Omittable()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true, require_tld: false })
  @MaxLength(DQG_SOURCE_URL_MAX_LENGTH)
  @ApiPropertyOptional({ example: 'https://api-sandbox.csdlduoc.com.vn/v2' })
  sourceUrl?: string;

  @Omittable()
  @IsInt()
  @Min(DQG_SYNC_CONCURRENCY_MIN)
  @Max(DQG_SYNC_CONCURRENCY_MAX)
  @ApiPropertyOptional({ example: 3 })
  syncConcurrency?: number;

  @Omittable()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(DQG_SYNC_RPS_MIN)
  @Max(DQG_SYNC_RPS_MAX)
  @ApiPropertyOptional({ example: 5 })
  syncRps?: number;

  @Omittable()
  @IsInt()
  @Min(DQG_SYNC_RETENTION_DAYS_MIN)
  @Max(DQG_SYNC_RETENTION_DAYS_MAX)
  @ApiPropertyOptional({ example: 30, description: 'Số ngày giữ danh sách thuốc/đơn vị chi tiết của mỗi đợt đồng bộ' })
  syncHistoryRetentionDays?: number;
}
