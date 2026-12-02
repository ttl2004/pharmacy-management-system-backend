import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { VIETNAM_PHONE_PATTERN } from 'src/common/utils/phone.util';
import { toVietnamPhone } from 'src/common/utils/string-transform.util';
import { HEALTH_CONTENT_MAX, HEALTH_FOR_WHOM_MAX } from 'src/modules/feature-customer/health-record/health-record.constants';

/** Số bản bệnh sử tối đa khai kèm một đơn. */
export const MAX_ORDER_HEALTH_RECORDS = 10;

/** Cắt khoảng trắng hai đầu trước khi kiểm độ dài; giá trị không phải chuỗi để nguyên cho validator báo lỗi kiểu. */
export const trimText = ({ value }: { value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

/** Một bản bệnh sử khai ngay trong đơn POS. Nội dung không bao giờ vào nhật ký. */
export class OrderHealthRecordRequest {
  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(HEALTH_FOR_WHOM_MAX)
  @ApiProperty({ example: 'Mẹ', description: 'Nhãn "Mua cho", 1..50 ký tự' })
  forWhom: string;

  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(HEALTH_CONTENT_MAX)
  @ApiProperty({ description: 'Nội dung bệnh sử, 1..4000 ký tự' })
  content: string;
}

/** Gắn SĐT cho đơn đã lập ở dạng khách lẻ. */
export class AttachOrderCustomerRequest {
  @Transform(toVietnamPhone)
  @Matches(VIETNAM_PHONE_PATTERN, { message: 'phone phải là SĐT Việt Nam' })
  @ApiProperty({ example: '0912345678', description: 'SĐT người mua. Chưa có hồ sơ thì hệ thống tự tạo.' })
  phone: string;

  @IsOptional()
  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @ApiPropertyOptional({ example: 'Chị Mai', description: 'Chỉ dùng khi SĐT chưa có hồ sơ; đã có thì giữ tên cũ' })
  name?: string;
}
