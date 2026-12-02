import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Địa chỉ nhận hàng của khách (dùng chung toàn chuỗi). Các trường phụ để trống = chuỗi rỗng, khớp contract FE. */
export class CreateCustomerAddressRequest {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional({ example: 'Nhà riêng' })
  label?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  receiverName?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  @ApiPropertyOptional()
  phone?: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  @ApiProperty({ description: 'Số nhà, đường' })
  address: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional({ description: 'Tỉnh/thành, rỗng = chưa chọn' })
  province?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  ward?: string;
}

/** Sửa từng trường: không gửi = giữ nguyên; `address` nếu gửi thì không được rỗng. */
export class UpdateCustomerAddressRequest {
  // label/receiverName/phone/province/ward là cột NOT NULL: dùng ValidateIf (không dùng IsOptional, nó cho null lọt
  // xuống Prisma -> 500); gửi null bị IsString chặn -> 400. Muốn xoá thì gửi chuỗi rỗng.
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  label?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  receiverName?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  @ApiPropertyOptional()
  phone?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  @ApiPropertyOptional()
  address?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  province?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  ward?: string;
}
