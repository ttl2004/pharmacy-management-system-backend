import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { IsDateOnly } from 'src/common/validators/is-date-only.validator';

/** Bộ lọc màn thống kê OCR; cùng quy ước ngày với thống kê chatbot (giờ VN). */
export class OcrStatsQuery {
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
