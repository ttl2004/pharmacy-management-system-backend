import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class LoginRequest {
  @ApiProperty({ description: 'Tên đăng nhập', example: 'admin' })
  @IsString({ message: '$property phải là chuỗi ký tự' })
  @IsNotEmpty({ message: '$property không được để trống' })
  @MaxLength(255, { message: '$property không được vượt quá $constraint1 ký tự' })
  username: string;

  @ApiProperty({ example: 'Mat-khau-cua-ban1' })
  @IsString({ message: '$property phải là chuỗi ký tự' })
  @IsNotEmpty({ message: '$property không được để trống' })
  @MaxLength(1024, { message: '$property không được vượt quá $constraint1 ký tự' })
  password: string;

  @ApiPropertyOptional({
    description:
      'RT cũ của chính trình duyệt này — chỉ nhận khi AUTH_REFRESH_IN_BODY=true và không có cookie. Dùng để thu hồi phiên cũ khi đăng nhập lại (không chiếm thêm chỗ trong giới hạn 5 thiết bị).',
  })
  @IsOptional()
  @IsString({ message: '$property phải là chuỗi ký tự' })
  @MaxLength(256, { message: '$property không được vượt quá $constraint1 ký tự' })
  refreshToken?: string;
}
