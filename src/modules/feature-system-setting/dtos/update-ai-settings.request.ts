import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean, IsInt, IsNotEmpty, IsObject, IsString, IsUrl, Max, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';
import {
  AI_API_KEY_MAX_LENGTH, AI_MAX_TIMEOUT_MS, AI_MIN_TIMEOUT_MS, AI_MODEL_MAX_LENGTH,
} from '../ai-setting-fields';

/** Trường không bắt buộc nhưng KHÔNG nhận `null`: chỉ bỏ qua kiểm tra khi trường không được gửi (`undefined`). */
const Omittable = () => ValidateIf((_object: unknown, value: unknown) => value !== undefined);

const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));

export class UpdateAiSummaryRequest {
  @Omittable()
  @IsBoolean()
  @ApiPropertyOptional()
  enabled?: boolean;

  /** Đổi URL bắt buộc kèm `apiKey` trong cùng request (kiểm ở service). */
  @Omittable()
  @Trim()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @ApiPropertyOptional({ example: 'https://api.deepseek.com' })
  baseUrl?: string;

  @Omittable()
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(AI_MODEL_MAX_LENGTH)
  @ApiPropertyOptional({ example: 'deepseek-chat' })
  model?: string;

  @Omittable()
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(AI_API_KEY_MAX_LENGTH)
  @ApiPropertyOptional({ writeOnly: true, description: 'Chỉ ghi. Không gửi = giữ nguyên key đang có.' })
  apiKey?: string;

  @Omittable()
  @IsInt()
  @Min(AI_MIN_TIMEOUT_MS)
  @Max(AI_MAX_TIMEOUT_MS)
  @ApiPropertyOptional({ example: 20000, description: 'Mili giây' })
  timeoutMs?: number;
}

/** Body `PATCH /system-settings/ai`: gửi trường nào cập nhật trường đó. */
export class UpdateAiSettingsRequest {
  @Omittable()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateAiSummaryRequest)
  @ApiPropertyOptional({ type: UpdateAiSummaryRequest })
  summary?: UpdateAiSummaryRequest;
}
