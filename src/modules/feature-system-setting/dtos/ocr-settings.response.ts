import { ApiProperty } from '@nestjs/swagger';

/**
 * Giá trị lấy nguyên từ DB: có thể `null` hoặc sai luật nếu từng bị sửa bằng SQL, để màn hình vẫn mở được mà sửa lại.
 * API key không bao giờ có trong response, chỉ có cờ đã cấu hình.
 */
export class OcrVisionSettingsResponse {
  @ApiProperty()
  apiKeyConfigured: boolean;

  @ApiProperty({ type: Number, nullable: true, example: 60 })
  timeoutSeconds: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1.5, description: 'USD / 1.000 ảnh' })
  pricePer1000Usd: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1000, description: 'Số ảnh miễn phí mỗi tháng' })
  freeImagesPerMonth: number | null;
}

export class OcrVisionQuotaResponse {
  @ApiProperty({ example: '2026-12' })
  month: string;

  @ApiProperty({ example: 1000 })
  freeLimit: number;

  @ApiProperty({ example: 320 })
  usedImages: number;

  @ApiProperty({ example: 680 })
  remainingFree: number;
}

export class OcrExtractionSettingsResponse {
  @ApiProperty({ type: String, nullable: true, example: 'openrouter' })
  provider: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'deepseek/deepseek-v4-flash' })
  model: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'https://openrouter.ai/api/v1' })
  baseUrl: string | null;

  @ApiProperty()
  apiKeyConfigured: boolean;

  @ApiProperty({ type: Number, nullable: true, example: 180 })
  timeoutSeconds: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 16000, description: 'Số token tối đa khi trích trường' })
  maxTokens: number | null;
}

export class OcrSectionSplitSettingsResponse {
  @ApiProperty({ type: Boolean, nullable: true })
  enabled: boolean | null;

  @ApiProperty({ type: Number, nullable: true, example: 3 })
  minFound: number | null;
}

export class OcrImageSettingsResponse {
  @ApiProperty({ type: Number, nullable: true, example: 2400 })
  maxSide: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 85 })
  quality: number | null;
}

export class OcrUploadSettingsResponse {
  @ApiProperty({ type: Number, nullable: true, example: 20 })
  maxImages: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 5, description: 'Dung lượng mỗi ảnh (MiB)' })
  maxImageMb: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 20, description: 'Dung lượng tài liệu PDF/DOCX (MiB)' })
  maxDocumentMb: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 30, description: 'Số trang PDF tối đa' })
  maxPdfPages: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 20, description: 'Số thuốc tối đa mỗi lần nhập HDSD hàng loạt' })
  maxImportLeaflets: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 100, description: 'Dung lượng file nhập HDSD hàng loạt (MiB)' })
  maxImportMb: number | null;
}

export class OcrUploadLimitsResponse {
  @ApiProperty({ type: Number, minimum: 1, example: 20 })
  maxImages: number;

  @ApiProperty({ type: Number, minimum: 1, example: 5, description: 'Dung lượng mỗi ảnh (MiB)' })
  maxImageMb: number;

  @ApiProperty({ type: Number, minimum: 1, example: 20, description: 'Dung lượng tài liệu PDF/DOCX (MiB)' })
  maxDocumentMb: number;

  @ApiProperty({ type: Number, minimum: 1, example: 30, description: 'Số trang PDF tối đa' })
  maxPdfPages: number;

  @ApiProperty({ type: Number, minimum: 1, example: 20, description: 'Số thuốc tối đa mỗi lần nhập HDSD hàng loạt' })
  maxImportLeaflets: number;

  @ApiProperty({ type: Number, minimum: 1, example: 100, description: 'Dung lượng file nhập HDSD hàng loạt (MiB)' })
  maxImportMb: number;
}

export class OcrFeedbackSettingsResponse {
  @ApiProperty({ type: Number, nullable: true, example: 0.9 })
  minorEditThreshold: number | null;
}

export class OcrSettingsResponse {
  @ApiProperty({ type: String, nullable: true, example: 'vision' })
  engine: string | null;

  @ApiProperty({ type: OcrVisionSettingsResponse })
  vision: OcrVisionSettingsResponse;

  @ApiProperty({ type: OcrVisionQuotaResponse })
  visionQuota: OcrVisionQuotaResponse;

  @ApiProperty({ type: OcrExtractionSettingsResponse })
  extraction: OcrExtractionSettingsResponse;

  @ApiProperty({ type: OcrSectionSplitSettingsResponse })
  sectionSplit: OcrSectionSplitSettingsResponse;

  @ApiProperty({ type: OcrImageSettingsResponse })
  image: OcrImageSettingsResponse;

  @ApiProperty({ type: OcrUploadSettingsResponse })
  upload: OcrUploadSettingsResponse;

  @ApiProperty({ type: OcrFeedbackSettingsResponse })
  feedback: OcrFeedbackSettingsResponse;
}
