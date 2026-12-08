import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { GUIDANCE_NOTE_MAX, GUIDANCE_TEXT_MAX } from '../guidance/order-guidance.types';
import { trimText } from './order-health.request';

const SEVERITIES = ['major', 'moderate', 'minor', 'unknown'] as const;
const MAX_ITEMS = 100;
const MAX_ENTRIES = 100;
const NAME_MAX = 250;

/** Đoạn chữ ẩn/sửa được. Chữ có thể rỗng (nhân viên xoá hết), nên không `IsNotEmpty`. */
class GuidanceTextDto {
  @IsString()
  @MaxLength(GUIDANCE_TEXT_MAX)
  text: string;

  @IsBoolean()
  edited: boolean;

  @IsBoolean()
  hidden: boolean;
}

class GuidancePairDto extends GuidanceTextDto {
  @IsString()
  @MaxLength(NAME_MAX)
  otherProductName: string;

  @IsIn(SEVERITIES)
  level: (typeof SEVERITIES)[number];

  @IsString()
  @MaxLength(GUIDANCE_TEXT_MAX)
  management: string;
}

class GuidanceDiseaseDto extends GuidanceTextDto {
  @IsString()
  @MaxLength(NAME_MAX)
  diseaseName: string;

  @IsIn(SEVERITIES)
  severity: (typeof SEVERITIES)[number];
}

class GuidanceFoodDto extends GuidanceTextDto {
  @IsString()
  @MaxLength(NAME_MAX)
  foodName: string;

  @IsIn(SEVERITIES)
  severity: (typeof SEVERITIES)[number];

  @IsString()
  @MaxLength(GUIDANCE_TEXT_MAX)
  management: string;
}

class GuidanceItemDto {
  @IsUUID()
  orderItemId: string;

  // Client gửi nguyên bản nháp nên có tên thuốc; BE bỏ qua và dùng tên bản sao trên dòng đơn.
  @IsOptional()
  @IsString()
  @MaxLength(NAME_MAX)
  productName?: string;

  @IsBoolean()
  hidden: boolean;

  @IsBoolean()
  hasData: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => GuidanceTextDto)
  dosage?: GuidanceTextDto | null;

  @IsArray()
  @ArrayMaxSize(MAX_ENTRIES)
  @ValidateNested({ each: true })
  @Type(() => GuidancePairDto)
  pairInteractions: GuidancePairDto[];

  @IsArray()
  @ArrayMaxSize(MAX_ENTRIES)
  @ValidateNested({ each: true })
  @Type(() => GuidanceDiseaseDto)
  diseaseWarnings: GuidanceDiseaseDto[];

  @IsArray()
  @ArrayMaxSize(MAX_ENTRIES)
  @ValidateNested({ each: true })
  @Type(() => GuidanceFoodDto)
  foodWarnings: GuidanceFoodDto[];
}

class GuidanceSellerNoteDto {
  @Transform(trimText)
  @IsString()
  @MaxLength(GUIDANCE_NOTE_MAX)
  text: string;
}

class GuidanceContentDto {
  @IsArray()
  @ArrayMaxSize(MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => GuidanceItemDto)
  items: GuidanceItemDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => GuidanceSellerNoteDto)
  sellerNote?: GuidanceSellerNoteDto | null;

  // BE tự gắn lại `version`, `generatedAt`, `disclaimer` khi lưu; nhận để client gửi nguyên bản nháp không bị từ chối.
  @IsOptional()
  version?: unknown;

  @IsOptional()
  generatedAt?: unknown;

  @IsOptional()
  disclaimer?: unknown;
}

export class SaveOrderGuidanceRequest {
  @ValidateNested()
  @Type(() => GuidanceContentDto)
  @IsNotEmpty()
  @ApiProperty({ description: 'Bản hướng dẫn đã duyệt (cùng hình dạng với nháp từ GET /order/:id/guidance)' })
  content: GuidanceContentDto;

  @IsBoolean()
  @ApiProperty({ description: 'true = in QR kèm hoá đơn (bật link công khai); false = tắt link cũ nếu có' })
  qrEnabled: boolean;
}
