import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderChannel, OrderStatus, PaymentMethod } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { VIETNAM_PHONE_PATTERN } from 'src/common/utils/phone.util';
import { toVietnamPhone } from 'src/common/utils/string-transform.util';
import { IsDateOnly } from 'src/common/validators/is-date-only.validator';
import { AbstractBaseQuery } from 'src/providers/abstract-base/abstract-base.query';
import { HEALTH_FOR_WHOM_MAX } from 'src/modules/feature-customer/health-record/health-record.constants';
import { MAX_LINE_QUANTITY, MAX_MONEY, MAX_ORDER_LINES } from '../../core/sales.constants';
import { MAX_ORDER_HEALTH_RECORDS, OrderHealthRecordRequest, trimText } from './order-health.request';

/** Một dòng đơn: chỉ đơn vị bán và số lượng. Giá, tên, lô do server tự lấy. */
export class OrderItemRequest {
  @IsUUID()
  @ApiProperty({ description: 'Đơn vị bán (product_units.id) — Viên, Hộp…' })
  productUnitId: string;

  @IsInt()
  @Min(1)
  @Max(MAX_LINE_QUANTITY)
  @ApiProperty({ example: 2 })
  quantity: number;

  @IsOptional()
  @Transform(trimText)
  @IsString()
  @MaxLength(HEALTH_FOR_WHOM_MAX)
  @ApiPropertyOptional({
    example: 'Mẹ',
    description: 'Nhãn "Mua cho" của dòng (tối đa 50 ký tự). Bỏ trống hoặc rỗng = không gắn nhãn (lưu NULL).',
  })
  forWhom?: string;
}

/** Mọi trường tuỳ chọn (PHA-51): gửi object thì ghi đè toàn bộ các cột đơn thuốc, trường thiếu = xoá. */
export class PrescriptionRequest {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @ApiPropertyOptional({ example: 'DT-2026-0001' })
  code?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @ApiPropertyOptional({ example: 'BS. Nguyễn Văn A' })
  prescriberName?: string;

  @IsOptional()
  @IsDateOnly()
  @ApiPropertyOptional({ example: '2026-12-01', description: 'Ngày kê đơn' })
  prescribedAt?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @ApiPropertyOptional({ example: 'Phòng khám Đa khoa An Bình', description: 'Cơ sở khám bệnh' })
  facility?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @ApiPropertyOptional({ example: 'Viêm họng cấp' })
  diagnosis?: string;

  @IsOptional()
  @IsUrl()
  @MaxLength(1000)
  @ApiPropertyOptional({ description: 'Ảnh chụp đơn thuốc' })
  imageUrl?: string;
}

class OrderLinesRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ORDER_LINES)
  @ValidateNested({ each: true })
  @Type(() => OrderItemRequest)
  @ApiProperty({ type: [OrderItemRequest] })
  items: OrderItemRequest[];

  @IsOptional()
  @ValidateNested()
  @Type(() => PrescriptionRequest)
  @ApiPropertyOptional({ type: PrescriptionRequest, description: 'Thông tin đơn thuốc (tuỳ chọn)' })
  prescription?: PrescriptionRequest;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(64000, { each: true })
  @ApiPropertyOptional({
    type: [String],
    description:
      'Các phiếu duyệt của dược sĩ (`POST /sales/interaction-approvals`) khi giỏ có cảnh báo tương tác nghiêm trọng. ' +
      'Sửa đơn mà không gửi → xoá bản duyệt cũ.',
  })
  interactionApprovalTokens?: string[];
}

export class CreatePosOrderRequest extends OrderLinesRequest {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Bảng giá áp cho đơn/giỏ. Bỏ trống = Bảng giá chung' })
  priceBookId?: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh bán. PM/SS bỏ trống = chi nhánh mình; ADMIN bắt buộc.' })
  branchId?: string;

  @IsOptional()
  @Transform(toVietnamPhone)
  @Matches(VIETNAM_PHONE_PATTERN, { message: 'customerPhone phải là SĐT Việt Nam' })
  @ApiPropertyOptional({
    example: '0912345678',
    description:
      'SĐT người mua. Chưa có hồ sơ thì hệ thống tự tạo (không có tài khoản đăng nhập). Bỏ trống = khách lẻ.',
  })
  customerPhone?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @ApiPropertyOptional({ example: 'Chị Mai', description: 'Chỉ dùng khi SĐT chưa có hồ sơ; đã có thì giữ tên cũ' })
  customerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @ApiPropertyOptional()
  note?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ORDER_HEALTH_RECORDS)
  @ValidateNested({ each: true })
  @Type(() => OrderHealthRecordRequest)
  @ApiPropertyOptional({
    type: [OrderHealthRecordRequest],
    description: 'Bệnh sử khai ngay trong đơn (tối đa 10 bản). Cần quyền `health-record:create` và `healthConsent` khi khách chưa đồng ý.',
  })
  healthRecords?: OrderHealthRecordRequest[];

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    description:
      'Khách đồng ý lưu thông tin sức khỏe. Bắt buộc true khi có `healthRecords` và (đơn khách lẻ hoặc khách chưa từng đồng ý).',
  })
  healthConsent?: boolean;
}

/** Thay TOÀN BỘ dòng đơn (luật S3). `prescription` gửi thì ghi đè, không gửi thì giữ nguyên. */
export class ReplaceOrderItemsRequest extends OrderLinesRequest {}

export class PayOrderRequest {
  @IsIn([PaymentMethod.CASH, PaymentMethod.BANK_TRANSFER, PaymentMethod.CARD])
  @ApiProperty({ enum: [PaymentMethod.CASH, PaymentMethod.BANK_TRANSFER, PaymentMethod.CARD] })
  method: PaymentMethod;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @ApiPropertyOptional({ description: 'Mã tham chiếu chuyển khoản — trùng mã đã ghi → 1601' })
  transactionCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  @ApiPropertyOptional()
  note?: string;
}

/** Xem trước lô FEFO cho giỏ hàng (không giữ hàng). */
export class PreviewAllocationRequest {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Bảng giá áp cho đơn/giỏ. Bỏ trống = Bảng giá chung' })
  priceBookId?: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh bán. PM/SS bỏ trống = chi nhánh mình; ADMIN bắt buộc.' })
  branchId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ORDER_LINES)
  @ValidateNested({ each: true })
  @Type(() => OrderItemRequest)
  @ApiProperty({ type: [OrderItemRequest] })
  items: OrderItemRequest[];
}

export class CancelOrderRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @ApiProperty({ example: 'Khách đổi ý' })
  reason: string;
}

/** Huỷ hoá đơn ĐÃ THU: ngoài lý do còn phải khai số tiền đã hoàn cho khách = đúng tổng hoá đơn (kiểm ở service). */
export class VoidPaidOrderRequest extends CancelOrderRequest {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_MONEY)
  @ApiPropertyOptional({
    example: 100000,
    description: 'Bắt buộc khi đơn > 0đ và phải BẰNG ĐÚNG tổng đơn (huỷ là hoàn toàn bộ); đơn 0đ không gửi',
  })
  refundAmount?: number;

  @IsOptional()
  @IsIn([PaymentMethod.CASH, PaymentMethod.BANK_TRANSFER, PaymentMethod.CARD])
  @ApiPropertyOptional({
    enum: [PaymentMethod.CASH, PaymentMethod.BANK_TRANSFER, PaymentMethod.CARD],
    description: 'Bắt buộc khi refundAmount > 0',
  })
  refundMethod?: PaymentMethod;
}

export class OrderQuery extends AbstractBaseQuery {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'ADMIN lọc theo chi nhánh; PM/SS chỉ được chi nhánh mình' })
  branchId?: string;

  @IsOptional()
  @IsEnum(OrderChannel)
  @ApiPropertyOptional({ enum: OrderChannel })
  channel?: OrderChannel;

  @IsOptional()
  @IsEnum(OrderStatus)
  @ApiPropertyOptional({ enum: OrderStatus })
  status?: OrderStatus;

  @IsOptional()
  @IsDateOnly()
  @ApiPropertyOptional()
  fromDate?: string;

  @IsOptional()
  @IsDateOnly()
  @ApiPropertyOptional()
  toDate?: string;
}

/**
 * Tra hàng cho màn bán tại quầy. Một API cho cả hai chế độ: bán nhanh (quét `barcode` hoặc gõ `search`) và bán thường
 * (lưới sản phẩm, lọc `categoryId`). Có `barcode` thì bỏ qua `search`/`categoryId`.
 */
export class PosProductQuery extends AbstractBaseQuery {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Bảng giá áp cho đơn/giỏ. Bỏ trống = Bảng giá chung' })
  priceBookId?: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh bán. PM/SS bỏ trống = chi nhánh mình; ADMIN bắt buộc.' })
  branchId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @ApiPropertyOptional({ description: 'Mã vạch vừa quét — khớp chính xác mã của sản phẩm hoặc của một đơn vị bán' })
  barcode?: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Lọc theo danh mục (lưới sản phẩm của chế độ bán thường)' })
  categoryId?: string;
}
