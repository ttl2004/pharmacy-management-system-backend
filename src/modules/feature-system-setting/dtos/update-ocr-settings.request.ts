import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsPositive,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  OCR_API_KEY_MAX_LENGTH,
  OCR_ENGINES,
  OCR_EXTRACTION_MAX_TOKENS_DEFAULT,
  OCR_EXTRACTION_MAX_TOKENS_MAX,
  OCR_EXTRACTION_MAX_TOKENS_MIN,
  OCR_EXTRACTION_PROVIDERS,
  OCR_MAX_IMAGE_SIDE,
  OCR_MAX_TIMEOUT_SECONDS,
  OCR_MIN_TIMEOUT_SECONDS,
  OCR_MODEL_MAX_LENGTH,
  OCR_UPLOAD_FILE_COUNT_MAX,
  OCR_UPLOAD_IMAGE_MB_MAX,
  OCR_UPLOAD_DOCUMENT_MB_MAX,
  OCR_UPLOAD_IMPORT_LEAFLETS_MAX,
  OCR_UPLOAD_IMPORT_MB_MAX,
  OCR_UPLOAD_PDF_PAGES_MAX,
} from '../ocr-setting-fields';

/**
 * Trường không bắt buộc nhưng KHÔNG nhận `null`: `@IsOptional()` cho `null` lọt qua rồi ghi vào DB, làm dịch vụ OCR
 * đánh lỗi mọi job. Ở đây chỉ bỏ qua kiểm tra khi trường không được gửi (`undefined`).
 *
 * Thông báo lỗi dùng mặc định của class-validator: nêu tên trường và luật, không lặp lại giá trị đã gửi.
 */
const Omittable = () => ValidateIf((_object: unknown, value: unknown) => value !== undefined);

const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));

// Truyền thẳng class cho Swagger: hàm lười không tên làm sinh `$ref` rỗng trên `/docs`.
const NestedGroup = (group: new () => object) =>
  applyDecorators(
    Omittable(),
    IsObject(),
    ValidateNested(),
    Type(() => group),
    ApiPropertyOptional({ type: group }),
  );

const ApiKey = () =>
  applyDecorators(
    Omittable(),
    Trim(),
    IsString(),
    IsNotEmpty(),
    MaxLength(OCR_API_KEY_MAX_LENGTH),
    ApiPropertyOptional({ writeOnly: true, description: 'Chỉ ghi. Không gửi = giữ nguyên key đang có.' }),
  );

const TimeoutSeconds = () =>
  applyDecorators(
    Omittable(),
    IsInt(),
    Min(OCR_MIN_TIMEOUT_SECONDS),
    Max(OCR_MAX_TIMEOUT_SECONDS),
    ApiPropertyOptional({ type: Number, example: 60 }),
  );

export class UpdateOcrVisionRequest {
  @ApiKey()
  apiKey?: string;

  @TimeoutSeconds()
  timeoutSeconds?: number;

  @Omittable()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1_000_000)
  @ApiPropertyOptional({ example: 1.5, description: 'USD / 1.000 ảnh' })
  pricePer1000Usd?: number;

  @Omittable()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  @ApiPropertyOptional({ example: 1000, description: 'Số ảnh miễn phí mỗi tháng của cả hệ thống' })
  freeImagesPerMonth?: number;
}

/** Chỉnh tay số ảnh Vision đã dùng trong tháng (nhập theo Google Cloud Console khi bật theo dõi giữa tháng). */
export class UpdateVisionQuotaRequest {
  @Omittable()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  @ApiPropertyOptional({ example: 1200 })
  usedImages?: number;
}

export class UpdateOcrExtractionRequest {
  @Omittable()
  @IsIn(OCR_EXTRACTION_PROVIDERS)
  @ApiPropertyOptional({ enum: OCR_EXTRACTION_PROVIDERS })
  provider?: string;

  @Omittable()
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(OCR_MODEL_MAX_LENGTH)
  @ApiPropertyOptional({ example: 'deepseek-chat' })
  model?: string;

  /** Đổi URL bắt buộc kèm `apiKey` trong cùng request (kiểm ở service). */
  @Omittable()
  @Trim()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @ApiPropertyOptional({ example: 'https://api.deepseek.com' })
  baseUrl?: string;

  @ApiKey()
  apiKey?: string;

  @TimeoutSeconds()
  timeoutSeconds?: number;

  @Omittable()
  @IsInt()
  @Min(OCR_EXTRACTION_MAX_TOKENS_MIN)
  @Max(OCR_EXTRACTION_MAX_TOKENS_MAX)
  @ApiPropertyOptional({
    minimum: OCR_EXTRACTION_MAX_TOKENS_MIN,
    maximum: OCR_EXTRACTION_MAX_TOKENS_MAX,
    example: OCR_EXTRACTION_MAX_TOKENS_DEFAULT,
  })
  maxTokens?: number;
}

export class UpdateOcrSectionSplitRequest {
  @Omittable()
  @IsBoolean()
  @ApiPropertyOptional()
  enabled?: boolean;

  @Omittable()
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({ example: 3 })
  minFound?: number;
}

export class UpdateOcrImageRequest {
  @Omittable()
  @IsInt()
  @IsPositive()
  @Max(OCR_MAX_IMAGE_SIDE)
  @ApiPropertyOptional({ example: 2400 })
  maxSide?: number;

  @Omittable()
  @IsInt()
  @Min(1)
  @Max(100)
  @ApiPropertyOptional({ example: 85 })
  quality?: number;
}

export class UpdateOcrFeedbackRequest {
  @Omittable()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  @ApiPropertyOptional({ example: 0.9 })
  minorEditThreshold?: number;
}

export class UpdateOcrUploadRequest {
  @Omittable()
  @IsInt()
  @Min(1)
  @Max(OCR_UPLOAD_FILE_COUNT_MAX)
  @ApiPropertyOptional({ minimum: 1, maximum: OCR_UPLOAD_FILE_COUNT_MAX, example: 20 })
  maxImages?: number;

  @Omittable()
  @IsInt()
  @Min(1)
  @Max(OCR_UPLOAD_IMAGE_MB_MAX)
  @ApiPropertyOptional({ minimum: 1, maximum: OCR_UPLOAD_IMAGE_MB_MAX, example: 5, description: 'MiB' })
  maxImageMb?: number;

  @Omittable()
  @IsInt()
  @Min(1)
  @Max(OCR_UPLOAD_DOCUMENT_MB_MAX)
  @ApiPropertyOptional({ minimum: 1, maximum: OCR_UPLOAD_DOCUMENT_MB_MAX, example: 20, description: 'MiB' })
  maxDocumentMb?: number;

  @Omittable()
  @IsInt()
  @Min(1)
  @Max(OCR_UPLOAD_PDF_PAGES_MAX)
  @ApiPropertyOptional({ minimum: 1, maximum: OCR_UPLOAD_PDF_PAGES_MAX, example: 30 })
  maxPdfPages?: number;

  @Omittable()
  @IsInt()
  @Min(1)
  @Max(OCR_UPLOAD_IMPORT_LEAFLETS_MAX)
  @ApiPropertyOptional({ minimum: 1, maximum: OCR_UPLOAD_IMPORT_LEAFLETS_MAX, example: 20 })
  maxImportLeaflets?: number;

  @Omittable()
  @IsInt()
  @Min(1)
  @Max(OCR_UPLOAD_IMPORT_MB_MAX)
  @ApiPropertyOptional({ minimum: 1, maximum: OCR_UPLOAD_IMPORT_MB_MAX, example: 100, description: 'MiB' })
  maxImportMb?: number;
}

/** Body `PATCH /system-settings/ocr`: gửi trường nào cập nhật trường đó. */
export class UpdateOcrSettingsRequest {
  @Omittable()
  @IsIn(OCR_ENGINES)
  @ApiPropertyOptional({ enum: OCR_ENGINES })
  engine?: string;

  @NestedGroup(UpdateOcrVisionRequest)
  vision?: UpdateOcrVisionRequest;

  @NestedGroup(UpdateVisionQuotaRequest)
  visionQuota?: UpdateVisionQuotaRequest;

  @NestedGroup(UpdateOcrExtractionRequest)
  extraction?: UpdateOcrExtractionRequest;

  @NestedGroup(UpdateOcrSectionSplitRequest)
  sectionSplit?: UpdateOcrSectionSplitRequest;

  @NestedGroup(UpdateOcrImageRequest)
  image?: UpdateOcrImageRequest;

  @NestedGroup(UpdateOcrUploadRequest)
  upload?: UpdateOcrUploadRequest;

  @NestedGroup(UpdateOcrFeedbackRequest)
  feedback?: UpdateOcrFeedbackRequest;
}
