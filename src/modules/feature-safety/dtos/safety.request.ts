import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Tối đa bằng số dòng một đơn có thể có. */
const MAX_CART_PRODUCTS = 100;

export class CartBuyerLineRequest {
  @IsUUID()
  @ApiProperty()
  productId: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(50)
  @ApiPropertyOptional({ description: 'Mã nhóm người mua của dòng; bỏ trống = chưa gán' })
  forWhom?: string;
}

export class SafetyCheckRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CART_PRODUCTS)
  @IsUUID(undefined, { each: true })
  @ApiProperty({ type: [String], description: 'Hàng hoá trong giỏ (thứ tự thêm vào giỏ)' })
  productIds: string[];

  // `safety-check` là route công khai: FE chỉ gửi mã nhóm ẩn danh (g1, g2...), không gửi tên người.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CART_PRODUCTS)
  @ValidateNested({ each: true })
  @Type(() => CartBuyerLineRequest)
  @ApiPropertyOptional({ type: [CartBuyerLineRequest], description: 'Dòng giỏ kèm người mua cho' })
  lines?: CartBuyerLineRequest[];
}

export class CreateInteractionApprovalRequest extends SafetyCheckRequest {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(4000, { each: true })
  @ApiPropertyOptional({ type: [String], description: 'Cặp cần duyệt; bỏ trống = mọi cảnh báo đang chặn bán' })
  approvalKeys?: string[];

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh bán (vai trò toàn chuỗi bắt buộc gửi, như lúc lập đơn)' })
  branchId?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @ApiPropertyOptional({
    description: 'Tài khoản dược sĩ; bỏ trống cả tài khoản lẫn mật khẩu = người đăng nhập tự duyệt',
  })
  username?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @ApiPropertyOptional({ description: 'Mật khẩu của dược sĩ duyệt' })
  password?: string;

  @Transform(trim)
  @IsString()
  @MinLength(20)
  @MaxLength(1000)
  @ApiProperty({ description: 'Lý do vẫn bán (≥ 20 ký tự)' })
  reason: string;
}
