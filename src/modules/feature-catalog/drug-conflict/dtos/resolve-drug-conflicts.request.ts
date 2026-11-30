import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsUUID, ValidateNested } from 'class-validator';

export const CONFLICT_CHOICES = ['KEEP_LOCAL', 'TAKE_SOURCE'] as const;
export type ConflictChoice = (typeof CONFLICT_CHOICES)[number];

export class ResolveConflictItem {
  @IsUUID()
  @ApiProperty()
  id: string;

  @IsIn(CONFLICT_CHOICES)
  @ApiProperty({
    enum: CONFLICT_CHOICES,
    description: 'KEEP_LOCAL = giữ giá trị hiện tại; TAKE_SOURCE = lấy giá trị nguồn',
  })
  choice: ConflictChoice;
}

export class ResolveDrugConflictsRequest {
  @IsUUID()
  @ApiProperty({ description: 'Đợt đồng bộ đang xem; chỉ duyệt được ở đợt thuốc mới nhất' })
  runId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ResolveConflictItem)
  @ApiProperty({ type: [ResolveConflictItem] })
  items: ResolveConflictItem[];
}
