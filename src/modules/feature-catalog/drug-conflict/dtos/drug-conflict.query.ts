import { ApiPropertyOptional } from '@nestjs/swagger';
import { DrugConflictStatus } from '@prisma/client';
import { IsEnum, IsIn, IsOptional, IsUUID } from 'class-validator';
import { AbstractBaseQuery } from 'src/providers/abstract-base/abstract-base.query';
import { DRUG_CONFLICT_FIELDS } from '../drug-conflict.constants';

export class DrugConflictQuery extends AbstractBaseQuery {
  @IsOptional()
  @IsEnum(DrugConflictStatus)
  @ApiPropertyOptional({ enum: DrugConflictStatus, description: 'Bỏ trống = mọi trạng thái' })
  status?: DrugConflictStatus;

  @IsOptional()
  @IsIn(DRUG_CONFLICT_FIELDS)
  @ApiPropertyOptional({ enum: DRUG_CONFLICT_FIELDS, description: 'Tên cột của drugs' })
  field?: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chỉ lấy xung đột trong danh sách chốt của đợt đồng bộ này' })
  runId?: string;
}
