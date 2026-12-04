import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LeafletErrorTag } from '@prisma/client';
import { ArrayUnique, IsArray, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/** Trùng giới hạn của `POST /extractions/fields` bên OCR. */
export const LEAFLET_TEXT_MAX_LENGTH = 200_000;
export const LEAFLET_NOTE_MAX_LENGTH = 2_000;

export class SaveLeafletTextRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(LEAFLET_TEXT_MAX_LENGTH)
  @ApiProperty({ maxLength: LEAFLET_TEXT_MAX_LENGTH })
  text: string;

  @IsInt()
  @Min(0)
  @ApiProperty({ description: '`revision` của bản nháp lúc tải; đã đổi thì trả 1632' })
  revision: number;
}

export class ApproveLeafletRequest extends SaveLeafletTextRequest {
  @IsInt()
  @Min(1)
  @Max(5)
  @ApiProperty({ minimum: 1, maximum: 5 })
  rating: number;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsEnum(LeafletErrorTag, { each: true })
  @ApiPropertyOptional({ enum: LeafletErrorTag, isArray: true })
  errorTags?: LeafletErrorTag[];

  @IsOptional()
  @IsString()
  @MaxLength(LEAFLET_NOTE_MAX_LENGTH)
  @ApiPropertyOptional({ maxLength: LEAFLET_NOTE_MAX_LENGTH })
  note?: string;
}

export class LeafletTextEvaluationResponse {
  @ApiProperty() revision: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  metrics: { cer: number; wer: number; similarity: number; rawChars: number; approvedChars: number };
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  segments: { op: 'equal' | 'insert' | 'delete'; text: string }[];
}
