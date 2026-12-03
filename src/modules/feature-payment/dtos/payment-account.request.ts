import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { PaymentProvider } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreatePaymentAccountRequest {
  @Transform(trim)
  @Matches(/^[A-Za-z0-9]{2,20}$/, { message: 'bankCode không hợp lệ' })
  @ApiProperty({ example: 'VCB', description: 'Mã ngân hàng dùng cho VietQR' })
  bankCode: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @ApiProperty({ example: 'Vietcombank' })
  bankName: string;

  @Transform(trim)
  @Matches(/^[A-Za-z0-9]{4,19}$/, { message: 'Số tài khoản gồm 4-19 chữ hoặc số, không dấu cách' })
  @ApiProperty({ example: '0123456789' })
  accountNumber: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @ApiProperty({ example: 'NHA THUOC SO' })
  accountHolder: string;

  @IsEnum(PaymentProvider)
  @ApiProperty({ enum: PaymentProvider })
  provider: PaymentProvider;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(8)
  @MaxLength(255)
  @ApiPropertyOptional({ description: 'Khoá webhook (chỉ ghi). Bắt buộc khi chọn hoặc đổi sang SEPAY / PAY2S.' })
  webhookSecret?: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional()
  isDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional()
  isActive?: boolean;
}

export class UpdatePaymentAccountRequest extends PartialType(CreatePaymentAccountRequest) {}
