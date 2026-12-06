import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { LEAFLET_TEXT_MAX_LENGTH } from './leaflet-review.request';

/** Tạo bản nháp tờ HDSD từ text có sẵn, không qua file và OCR. */
export class CreateTextLeafletDraftRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(LEAFLET_TEXT_MAX_LENGTH)
  @ApiProperty({ maxLength: LEAFLET_TEXT_MAX_LENGTH, description: 'Nội dung tờ HDSD, dán nguyên văn' })
  text: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Tải tờ HDSD cho một thuốc đã có' })
  targetDrugId?: string;
}
