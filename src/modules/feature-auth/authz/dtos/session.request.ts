import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class SessionSidParams {
  @ApiProperty({
    description: 'Mã phiên (`sid`) lấy từ GET /auth/sessions',
    example: '0b8f5c1e-6d0a-4f7e-9a51-3c2d1e0f9a77',
  })
  @IsString({ message: '$property phải là chuỗi ký tự' })
  @IsNotEmpty({ message: '$property không được để trống' })
  @MaxLength(50, { message: '$property không được vượt quá $constraint1 ký tự' })
  sid: string;
}
