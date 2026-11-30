import { ApiProperty } from '@nestjs/swagger';

/**
 * Giá trị lấy nguyên từ DB: có thể `null` hoặc sai luật nếu từng bị sửa bằng SQL. Khoá bí mật `DQG_SECRET_KEY` nằm
 * trong env, không bao giờ trả giá trị, chỉ có cờ đã cấu hình.
 */
export class DqgSettingsResponse {
  @ApiProperty({ type: String, nullable: true, example: 'https://api-sandbox.csdlduoc.com.vn/v2' })
  sourceUrl: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 3 })
  syncConcurrency: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 5 })
  syncRps: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 30 })
  syncHistoryRetentionDays: number | null;

  @ApiProperty({ description: 'Lịch tự động đồng bộ thuốc (tạm khoá, chưa sửa được qua web)', example: false })
  syncCronEnabled: boolean;

  @ApiProperty({ description: 'Env DQG_SECRET_KEY có và hợp lệ (32 byte base64/hex). Không trả giá trị khoá.' })
  secretKeyConfigured: boolean;
}
