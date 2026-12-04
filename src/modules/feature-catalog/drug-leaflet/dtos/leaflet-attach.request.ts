import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDefined, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';
import type { LeafletDrugFields } from '../ocr-field-mapping';
import { ManualDrugInput } from './manual-drug.request';

const FIELD_MAX_LENGTH = 50_000;
const LeafletField = () =>
  applyDecorators(IsOptional(), IsString(), MaxLength(FIELD_MAX_LENGTH), ApiPropertyOptional({ nullable: true }));

/** 17 trường tờ HDSD người dùng đã kiểm trên form; chỉ lưu cùng version, không ghi vào thuốc. */
export class LeafletFieldsInput implements Partial<LeafletDrugFields> {
  @LeafletField() registrationNumber?: string | null;
  @LeafletField() name?: string | null;
  @LeafletField() ingredients?: string | null;
  @LeafletField() strength?: string | null;
  @LeafletField() dosageFormText?: string | null;
  @LeafletField() packagingSpec?: string | null;
  @LeafletField() indications?: string | null;
  @LeafletField() contraindications?: string | null;
  @LeafletField() dosage?: string | null;
  @LeafletField() sideEffects?: string | null;
  @LeafletField() warnings?: string | null;
  @LeafletField() storage?: string | null;
  @LeafletField() manufacturerName?: string | null;
  @LeafletField() interactions?: string | null;
  @LeafletField() pregnancyLactation?: string | null;
  @LeafletField() overdose?: string | null;
  @LeafletField() shelfLife?: string | null;
}

export class AttachLeafletRequest {
  @IsUUID()
  @ApiProperty()
  drugId: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => LeafletFieldsInput)
  @ApiProperty({ type: LeafletFieldsInput })
  fields: LeafletFieldsInput;
}

export class AttachAndUpdateLeafletRequest {
  @IsUUID()
  @ApiProperty()
  drugId: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => ManualDrugInput)
  @ApiProperty({ type: ManualDrugInput })
  drug: ManualDrugInput;
}

export class LeafletAttachResponse {
  @ApiProperty() drugId: string;
  @ApiProperty({ description: 'false khi chỉ gắn version, thông tin thuốc giữ nguyên' }) drugUpdated: boolean;
}
