import { Body, Controller, Delete, Get, HttpCode, Put, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import type { FastifyReply } from 'fastify';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../feature-auth/permission/guards/permission.guard';
import { SupportQrService } from './support-qr.service';

/** 2MB nhị phân ≈ 2.8MB base64 — chặn sớm ở DTO trước khi giải mã. */
const MAX_DATA_URL_LENGTH = 2_800_064;

export class UploadSupportQrRequest {
  @IsString()
  @MaxLength(MAX_DATA_URL_LENGTH)
  @ApiProperty({ description: 'data:image/<png|jpeg|webp>;base64,…, tối đa 2MB' })
  dataUrl: string;
}

/**
 * Ảnh QR Zalo của trang "Góp ý / Báo lỗi". Đọc (thông tin + ảnh) CÔNG KHAI để `<img src>` dùng được mà không cần
 * gắn Bearer; đổi / xoá cần `system-setting:update` (mặc định chỉ SUPER_ADMIN).
 */
@Controller('support-qr')
@ApiTags('SystemSetting')
export class SupportQrController {
  constructor(private readonly qr: SupportQrService) {}

  @Get()
  @ApiOperation({
    description: 'CÔNG KHAI. `hasCustom` + `updatedAt` (dùng làm ?v= chống cache). Chưa có ảnh → FE dùng ảnh mặc định.',
  })
  info() {
    return this.qr.info();
  }

  /** Byte ảnh thô, không bọc envelope (`@Res()` không passthrough). Luôn xác thực lại với ETag/mtime ở trình duyệt. */
  @Get('image')
  @ApiProduces('image/png', 'image/jpeg', 'image/webp')
  @ApiOperation({ description: 'CÔNG KHAI. Ảnh QR đã tải lên; chưa có → RECORD_NOT_FOUND (1600).' })
  async image(@Res() reply: FastifyReply) {
    const { buffer, contentType } = await this.qr.read();
    await reply.header('Content-Type', contentType).header('Cache-Control', 'public, max-age=300').send(buffer);
  }

  @RequirePermissions('system-setting:update')
  @Put()
  @ApiBearerAuth(AUTH_JWT)
  @UseGuards(AuthzGuard, PermissionGuard)
  @ApiOperation({
    description: 'Thay ảnh QR: ảnh cũ bị xoá, ảnh mới được lưu ở data/support-qr/. PNG/JPEG/WEBP ≤ 2MB.',
  })
  replace(@Body() dto: UploadSupportQrRequest, @CurrentActor() actor: RequestActor) {
    return this.qr.replace(dto.dataUrl, actor);
  }

  @RequirePermissions('system-setting:update')
  @Delete()
  @HttpCode(200)
  @ApiBearerAuth(AUTH_JWT)
  @UseGuards(AuthzGuard, PermissionGuard)
  @ApiOperation({ description: 'Xoá ảnh tuỳ chỉnh, quay về ảnh mặc định.' })
  remove(@CurrentActor() actor: RequestActor) {
    return this.qr.remove(actor);
  }
}
