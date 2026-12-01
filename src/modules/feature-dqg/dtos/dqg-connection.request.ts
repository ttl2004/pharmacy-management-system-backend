import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

const emptyToUndefined = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || undefined : value;

export class ConnectDqgBranchRequest {
  @IsIn(['retail', 'chain'], { message: 'Chỉ hỗ trợ loại kết nối retail hoặc chain' })
  @ApiProperty({ enum: ['retail', 'chain'], description: 'Loại bán buôn (wholesale) không được hỗ trợ.' })
  connectionType!: 'retail' | 'chain';

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  @MaxLength(50)
  @ApiPropertyOptional({ description: 'Mã cơ sở trên cổng, chỉ lưu tham khảo (không gửi lên phiếu).' })
  storeId?: string;

  @Transform(emptyToUndefined)
  @IsNotEmpty({ message: 'Cần số giấy chứng nhận đủ điều kiện kinh doanh dược của chi nhánh' })
  @IsString()
  @MaxLength(50)
  @ApiProperty({ description: 'Số GCN của chi nhánh (`practice_license_code`), bắt buộc cả retail và chain.' })
  practiceLicenseCode!: string;

  @IsBoolean()
  @ApiProperty({ description: 'Tạo phiếu tồn đầu từ tồn kho hiện tại (chỉ khi chi nhánh chưa từng gửi tồn đầu).' })
  pushOpeningBalance!: boolean;
}

/** Cặp tên đăng nhập + mật khẩu dùng chung cho đổi tài khoản và kiểm tra đăng nhập. */
export class DqgCredentialsRequest {
  @Transform(emptyToUndefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @ApiProperty({
    description: 'Tên đăng nhập (mã số thuế) của tài khoản cơ sở chính. Trùng tên cũ = chỉ đổi mật khẩu.',
  })
  username!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @ApiProperty({ description: 'Mật khẩu; đăng nhập thử thành công mới lưu.' })
  password!: string;
}

export class UpdateDqgChainAccountRequest extends DqgCredentialsRequest {
  @IsIn(['password', 'switch'], { message: 'mode chỉ nhận password hoặc switch' })
  @ApiProperty({
    enum: ['password', 'switch'],
    description:
      '`password`: chỉ đổi mật khẩu (khác tên đăng nhập hiện tại → 1629). `switch`: đổi sang tài khoản khác (trùng tên hiện tại = đổi mật khẩu). Chưa có tài khoản thì bỏ qua.',
  })
  mode!: 'password' | 'switch';
}

/** Kiểm tra đăng nhập thử, không lưu, không cần `mode`. */
export class TestDqgChainAccountRequest extends DqgCredentialsRequest {}
