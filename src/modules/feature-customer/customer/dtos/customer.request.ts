import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateIf } from 'class-validator';
import { VIETNAM_PHONE_PATTERN } from 'src/common/utils/phone.util';
import { toVietnamPhone, trimUpperCase } from 'src/common/utils/string-transform.util';
import { IsDateOnly } from 'src/common/validators/is-date-only.validator';

export const CUSTOMER_GENDERS = ['male', 'female'] as const;
export const CUSTOMER_TYPES = ['individual', 'company'] as const;

const CODE_PATTERN = /^[A-Z0-9_-]+$/;
const PHONE_MESSAGE = 'phone phải là SĐT Việt Nam';

/** Ô nhập form gửi chuỗi rỗng khi để trống: coi như "không có giá trị" (null), còn lại cắt khoảng trắng hai đầu. */
const blankToNull = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? (value.trim() === '' ? null : value.trim()) : value;

/** Mã rỗng = để server tự sinh (tạo) / giữ mã cũ (sửa). */
const blankCodeToUndefined = ({ value }: { value: unknown }): unknown => {
  const upper = trimUpperCase({ value });
  return upper === '' ? undefined : upper;
};

export class CreateCustomerRequest {
  @IsOptional()
  @Transform(blankCodeToUndefined)
  @IsString()
  @MaxLength(20)
  @Matches(CODE_PATTERN, { message: 'code chỉ nhận chữ in hoa không dấu, chữ số, gạch ngang và gạch dưới' })
  @ApiPropertyOptional({ description: 'Bỏ trống = tự sinh KH + 6 số' })
  code?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @ApiProperty()
  name: string;

  // SĐT là khoá tra cứu toàn chuỗi nên bắt buộc và về một dạng chuẩn (cùng luật với customerPhone của đơn POS).
  @Transform(toVietnamPhone)
  @Matches(VIETNAM_PHONE_PATTERN, { message: PHONE_MESSAGE })
  @ApiProperty({ example: '0912345678' })
  phone: string;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(150)
  @Matches(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, { message: 'email không hợp lệ' })
  @ApiPropertyOptional()
  email?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsDateOnly()
  @ApiPropertyOptional({ example: '1990-05-20' })
  birthday?: string | null;

  @IsOptional()
  @IsIn(CUSTOMER_GENDERS)
  @ApiPropertyOptional({ enum: CUSTOMER_GENDERS, nullable: true })
  gender?: (typeof CUSTOMER_GENDERS)[number] | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(300)
  @ApiPropertyOptional()
  address?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  ward?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  province?: string | null;

  @IsOptional()
  @IsIn(CUSTOMER_TYPES)
  @ApiPropertyOptional({ enum: CUSTOMER_TYPES, default: 'individual' })
  type?: (typeof CUSTOMER_TYPES)[number];

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(200)
  @ApiPropertyOptional()
  companyName?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(20)
  @ApiPropertyOptional()
  taxCode?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(20)
  @ApiPropertyOptional({ description: 'CMND/CCCD' })
  idNumber?: string | null;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh gắn khách. Quản lý/nhân viên bỏ trống = chi nhánh mình; ADMIN bắt buộc.' })
  branchId?: string;
}

/**
 * Viết tay thay vì `PartialType` để phân biệt "không gửi" (giữ nguyên) với "gửi null/rỗng" (xoá giá trị): chỉ trường
 * tuỳ chọn mới được null; `name`, `phone` gửi null là lỗi. Nhóm và ghi chú không nằm ở đây (xem branch-profile).
 */
export class UpdateCustomerRequest {
  // Cột `code` NOT NULL: không dùng IsOptional (nó cho null lọt xuống Prisma -> 500); null bị IsString chặn -> 400.
  @ValidateIf((_, value) => value !== undefined)
  @Transform(blankCodeToUndefined)
  @IsString()
  @MaxLength(20)
  @Matches(CODE_PATTERN, { message: 'code chỉ nhận chữ in hoa không dấu, chữ số, gạch ngang và gạch dưới' })
  @ApiPropertyOptional({ description: 'Rỗng = giữ mã cũ' })
  code?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @ApiPropertyOptional()
  name?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(toVietnamPhone)
  @Matches(VIETNAM_PHONE_PATTERN, { message: PHONE_MESSAGE })
  @ApiPropertyOptional({ description: 'Đổi SĐT cần thêm quyền customer:manage' })
  phone?: string;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(150)
  @Matches(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, { message: 'email không hợp lệ' })
  @ApiPropertyOptional({ nullable: true })
  email?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsDateOnly()
  @ApiPropertyOptional({ nullable: true })
  birthday?: string | null;

  @IsOptional()
  @IsIn(CUSTOMER_GENDERS)
  @ApiPropertyOptional({ enum: CUSTOMER_GENDERS, nullable: true })
  gender?: (typeof CUSTOMER_GENDERS)[number] | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(300)
  @ApiPropertyOptional({ nullable: true })
  address?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional({ nullable: true })
  ward?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional({ nullable: true })
  province?: string | null;

  @ValidateIf((_, value) => value !== undefined)
  @IsIn(CUSTOMER_TYPES)
  @ApiPropertyOptional({ enum: CUSTOMER_TYPES })
  type?: (typeof CUSTOMER_TYPES)[number];

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(200)
  @ApiPropertyOptional({ nullable: true })
  companyName?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(20)
  @ApiPropertyOptional({ nullable: true })
  taxCode?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(20)
  @ApiPropertyOptional({ nullable: true })
  idNumber?: string | null;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh dùng để trả về nhóm/ghi chú trong kết quả (ADMIN toàn chuỗi).' })
  branchId?: string;
}

/** Nhóm và ghi chú của khách tại MỘT chi nhánh. Cả hai bắt buộc gửi (null = xoá) để không ghi đè nhầm. */
export class UpdateBranchProfileRequest {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh cần sửa. Quản lý/nhân viên bỏ trống = chi nhánh mình; ADMIN bắt buộc.' })
  branchId?: string;

  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  @ApiProperty({ nullable: true, type: String, description: 'Id nhóm khách (phải thuộc đúng chi nhánh này), null = bỏ nhóm' })
  groupId: string | null;

  @Transform(blankToNull)
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  @ApiProperty({ nullable: true, type: String })
  note: string | null;
}

export class LinkBranchRequest {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh cần gắn khách. Quản lý/nhân viên bỏ trống = chi nhánh mình; ADMIN bắt buộc.' })
  branchId?: string;
}
