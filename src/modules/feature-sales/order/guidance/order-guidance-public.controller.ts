import { Controller, Get, Header, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { OrderGuidanceService } from './order-guidance.service';

/** Trang khách quét QR mở lại nhiều lần; hạn mức theo IP, mỗi route đếm riêng. */
const PUBLIC_GUIDANCE_THROTTLE = { default: { limit: 120, ttl: 60_000 } };

/**
 * PHA-101: trang hướng dẫn dùng thuốc cho khách quét QR trên hoá đơn.
 * Route CÔNG KHAI cố ý: không gắn AuthzGuard/PermissionGuard, không cần Bearer token (mẫu `SafetyController`), chỉ giới
 * hạn số lần gọi theo IP. Chỉ trả những gì nhân viên đã duyệt: KHÔNG có giá, tên khách, mã đơn, id nội bộ, chẩn đoán.
 */
@Controller('public/guidance')
@ApiTags('Public guidance')
export class OrderGuidancePublicController {
  constructor(private readonly guidance: OrderGuidanceService) {}

  @Get(':token')
  @UseGuards(ThrottlerGuard)
  @Throttle(PUBLIC_GUIDANCE_THROTTLE)
  // Nội dung theo đơn, có thể bị nhân viên tắt bất cứ lúc nào: không cho cache, không cho công cụ tìm kiếm lập chỉ mục.
  @Header('Cache-Control', 'no-store')
  @Header('X-Robots-Tag', 'noindex')
  @ApiResponse({ status: 429, description: 'Gọi quá 120 lần/phút từ cùng một IP' })
  @ApiResponse({ status: 400, description: '1600 token không tồn tại hoặc QR đã tắt (không phân biệt hai trường hợp)' })
  @ApiOperation({ description: 'CÔNG KHAI, không cần đăng nhập. Hướng dẫn dùng thuốc của đơn theo token trong QR.' })
  get(@Param('token', new ParseUUIDPipe()) token: string) {
    return this.guidance.getPublic(token);
  }
}
