import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { VIETNAM_PHONE_PATTERN } from 'src/common/utils/phone.util';
import { toVietnamPhone } from 'src/common/utils/string-transform.util';
import { HEALTH_CONTENT_MAX, HEALTH_FOR_WHOM_MAX, HEALTH_REASON_MAX } from '../health-record.constants';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** SĐT chuẩn hoá như DTO khách; chuỗi rỗng (`?lookupPhone=`) coi như không gửi. */
const optionalPhone = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : toVietnamPhone({ value });

const PHONE_MESSAGE = 'lookupPhone phải là SĐT Việt Nam';

/** Query của hai API đọc: SĐT nhân viên vừa gõ để tra cứu tại quầy. */
export class HealthRecordAccessQuery {
  @IsOptional()
  @Transform(optionalPhone)
  @Matches(VIETNAM_PHONE_PATTERN, { message: PHONE_MESSAGE })
  @ApiPropertyOptional({ description: 'Trọn SĐT khách vừa gõ ở POS (cho phép xem khi khách chưa có ở chi nhánh)' })
  lookupPhone?: string;
}

export class CreateHealthRecordRequest {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(HEALTH_FOR_WHOM_MAX)
  @ApiProperty({ example: 'Bản thân', description: 'Nhãn "Mua cho", 1..50 ký tự' })
  forWhom: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(HEALTH_CONTENT_MAX)
  @ApiProperty({ description: 'Nội dung bệnh sử, 1..4000 ký tự' })
  content: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ description: 'Khách đồng ý lưu thông tin sức khỏe; bắt buộc true ở lần khai đầu tiên của khách' })
  consent?: boolean;

  @IsOptional()
  @Transform(optionalPhone)
  @Matches(VIETNAM_PHONE_PATTERN, { message: PHONE_MESSAGE })
  @ApiPropertyOptional({ description: 'Trọn SĐT khách vừa gõ ở POS, dùng khi khách chưa có ở chi nhánh' })
  lookupPhone?: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh khai báo; bắt buộc với quản trị toàn chuỗi, nhân viên bỏ trống' })
  branchId?: string;
}

export class InvalidateHealthRecordRequest {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(HEALTH_REASON_MAX)
  @ApiProperty({ description: 'Lý do bản này không còn đúng, 1..300 ký tự' })
  reason: string;
}
