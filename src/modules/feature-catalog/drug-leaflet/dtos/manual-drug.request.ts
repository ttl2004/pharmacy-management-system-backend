import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

/** Cắt khoảng trắng hai đầu trước khi kiểm, để chuỗi toàn khoảng trắng không lọt qua `@IsNotEmpty`. */
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/**
 * Thông tin thuốc MANUAL (tự thêm, có thể điền từ ảnh tờ HDSD): body `PATCH /drug/:id` và phần chính của `POST /drug`.
 * Độ dài tối đa theo cột của bảng `drugs`; cột Text không giới hạn. Trường tuỳ chọn gửi `null`/chuỗi rỗng để để trống.
 */
export class ManualDrugInput {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @ApiProperty({ example: 'VD-12345-12' })
  registrationNumber: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(250)
  @ApiProperty()
  name: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @ApiProperty({ description: 'Hoạt chất, nhiều hoạt chất nối bằng "; "' })
  ingredients: string;

  @IsOptional() @IsString() @MaxLength(2000) @ApiPropertyOptional({ nullable: true })
  strength?: string | null;

  @IsOptional() @IsString() @MaxLength(250) @ApiPropertyOptional({ nullable: true, description: 'Dạng bào chế nguyên văn' })
  dosageFormText?: string | null;

  @IsOptional() @IsString() @MaxLength(250) @ApiPropertyOptional({ nullable: true })
  packagingSpec?: string | null;

  @IsOptional() @IsString() @ApiPropertyOptional({ nullable: true })
  indications?: string | null;

  @IsOptional() @IsString() @ApiPropertyOptional({ nullable: true })
  contraindications?: string | null;

  @IsOptional() @IsString() @ApiPropertyOptional({ nullable: true })
  dosage?: string | null;

  @IsOptional() @IsString() @ApiPropertyOptional({ nullable: true })
  sideEffects?: string | null;

  @IsOptional() @IsString() @ApiPropertyOptional({ nullable: true })
  warnings?: string | null;

  @IsOptional() @IsString() @ApiPropertyOptional({ nullable: true })
  storage?: string | null;

  @IsOptional() @IsString() @MaxLength(250) @ApiPropertyOptional({ nullable: true })
  manufacturerName?: string | null;

  @IsOptional() @IsString() @ApiPropertyOptional({ nullable: true })
  interactions?: string | null;

  @IsOptional() @IsString() @ApiPropertyOptional({ nullable: true })
  pregnancyLactation?: string | null;

  @IsOptional() @IsString() @ApiPropertyOptional({ nullable: true })
  overdose?: string | null;

  @IsOptional() @IsString() @MaxLength(100) @ApiPropertyOptional({ nullable: true })
  shelfLife?: string | null;

  @IsBoolean()
  @ApiProperty({ description: 'Thuốc kê đơn; sản phẩm gắn thuốc này theo cờ này' })
  isPrescription: boolean;

  @IsOptional() @Transform(({ value }: { value: unknown }) => value ?? undefined) @IsInt() @Min(0) @Max(6)
  @ApiPropertyOptional({
    description: 'Kiểm soát đặc biệt: 0 không, 1 gây nghiện, 2 hướng thần, 3 tiền chất, 4 độc, 5 cấm, 6 phóng xạ; > 0 thì sản phẩm luôn bật cờ kiểm soát',
  })
  specialControlType?: number;

  @IsOptional() @IsString() @MaxLength(100) @ApiPropertyOptional({ nullable: true })
  drugGroup?: string | null;

  @IsOptional() @IsString() @MaxLength(100) @ApiPropertyOptional({ nullable: true })
  countryOfOrigin?: string | null;

  @IsOptional() @IsString() @MaxLength(100) @ApiPropertyOptional({ nullable: true })
  route?: string | null;
}

export const DUPLICATE_RESOLUTION_TYPES = ['OVERWRITE_MANUAL'] as const;
export type DuplicateResolutionType = (typeof DUPLICATE_RESOLUTION_TYPES)[number];

/** Cách xử lý khi trùng số đăng ký, gửi lại sau lỗi 1617 (`POST /drug` chỉ nhận OVERWRITE_MANUAL). */
export class DuplicateResolutionRequest {
  @IsIn(DUPLICATE_RESOLUTION_TYPES)
  @ApiProperty({ enum: DUPLICATE_RESOLUTION_TYPES })
  type: DuplicateResolutionType;

  @IsUUID()
  @ApiProperty({ description: 'Thuốc trùng được chọn (nằm trong `details` của lỗi trùng)' })
  drugId: string;
}
