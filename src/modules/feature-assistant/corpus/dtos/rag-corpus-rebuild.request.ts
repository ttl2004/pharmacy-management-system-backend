import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

export class RagCorpusRebuildRequest {
  @ApiPropertyOptional({ description: 'Dựng lại toàn bộ chỉ mục (mất nhiều giờ)', default: false })
  @IsOptional()
  @IsBoolean()
  full?: boolean;
}
