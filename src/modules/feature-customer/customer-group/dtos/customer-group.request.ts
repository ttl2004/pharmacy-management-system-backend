import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Ô ghi chú form gửi chuỗi rỗng khi để trống: coi là "không có ghi chú" (null). */
const blankToNull = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? (value.trim() === '' ? null : value.trim()) : value;

export class CustomerGroupQuery {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({
    description: 'Nhân viên chi nhánh bị khoá vào chi nhánh mình (gửi chi nhánh khác -> 1506). ADMIN bỏ trống = nhóm của mọi chi nhánh.',
  })
  branchId?: string;
}

export class CreateCustomerGroupRequest {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @ApiProperty({ example: 'VIP' })
  name: string;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(500)
  @ApiPropertyOptional({ nullable: true })
  note?: string | null;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh sở hữu nhóm. Quản lý/nhân viên bỏ trống = chi nhánh mình; ADMIN bắt buộc.' })
  branchId?: string;
}

/** Viết tay để phân biệt "không gửi" với "gửi null": chỉ `note` được null (xoá ghi chú). Không đổi được chi nhánh của nhóm. */
export class UpdateCustomerGroupRequest {
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @ApiPropertyOptional()
  name?: string;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(500)
  @ApiPropertyOptional({ nullable: true })
  note?: string | null;
}
