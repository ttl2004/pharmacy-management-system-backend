import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { IsDateOnly } from 'src/common/validators/is-date-only.validator';

export class AssistantStatsQuery {
  @IsDateOnly()
  @ApiProperty({ description: 'Từ ngày (giờ VN), YYYY-MM-DD', example: '2026-11-06' })
  from!: string;

  @IsDateOnly()
  @ApiProperty({ description: 'Đến hết ngày (giờ VN), YYYY-MM-DD; khoảng tối đa 366 ngày', example: '2026-12-05' })
  to!: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chỉ tính của một người dùng; bỏ trống = tất cả' })
  userId?: string;
}

export class AssistantDislikedQuery extends AssistantStatsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({ default: 1 })
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @ApiPropertyOptional({ default: 20 })
  limit?: number;
}
