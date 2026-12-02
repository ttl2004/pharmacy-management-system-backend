import { ApiProperty } from '@nestjs/swagger';

/**
 * Giá trị lấy nguyên từ DB: có thể `null` nếu từng bị sửa bằng SQL, để màn hình vẫn mở được mà sửa lại.
 * API key không bao giờ có trong response, chỉ có cờ đã cấu hình.
 */
export class AiSummarySettingsResponse {
  @ApiProperty({ type: Boolean, nullable: true })
  enabled: boolean | null;

  @ApiProperty({ type: String, nullable: true, example: 'https://api.deepseek.com' })
  baseUrl: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'deepseek-chat' })
  model: string | null;

  @ApiProperty()
  apiKeyConfigured: boolean;

  @ApiProperty({ type: Number, nullable: true, example: 20000, description: 'Mili giây' })
  timeoutMs: number | null;
}

export class AiSettingsResponse {
  @ApiProperty({ type: AiSummarySettingsResponse })
  summary: AiSummarySettingsResponse;
}
