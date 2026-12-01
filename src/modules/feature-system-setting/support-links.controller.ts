import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsString, MaxLength, ValidateNested } from 'class-validator';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import {
  AnyAuthenticated,
  RequirePermissions,
} from '../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../feature-auth/permission/guards/permission.guard';
import { MAX_LABEL_LENGTH, MAX_SUPPORT_LINKS, MAX_URL_LENGTH } from './support-link.rules';
import { SupportLinksService } from './support-links.service';

export class SupportLinkItemRequest {
  @IsString()
  @MaxLength(MAX_LABEL_LENGTH * 4)
  @ApiProperty({ description: `Nhãn hiển thị, 1–${MAX_LABEL_LENGTH} ký tự (sau khi cắt khoảng trắng)` })
  label: string;

  @IsString()
  @MaxLength(MAX_URL_LENGTH * 2)
  @ApiProperty({ description: 'Link http/https; FE tạo mã QR từ chuỗi này' })
  url: string;
}

export class ReplaceSupportLinksRequest {
  @IsArray()
  @ArrayMaxSize(MAX_SUPPORT_LINKS)
  @ValidateNested({ each: true })
  @Type(() => SupportLinkItemRequest)
  @ApiProperty({ type: [SupportLinkItemRequest], description: `Toàn bộ danh sách mới, tối đa ${MAX_SUPPORT_LINKS}` })
  items: SupportLinkItemRequest[];
}

/** Kênh hỗ trợ của trang "Góp ý / Báo lỗi": mọi người đã đăng nhập xem được, `system-setting:update` mới được lưu. */
@Controller('support-links')
@ApiTags('SystemSetting')
export class SupportLinksController {
  constructor(private readonly links: SupportLinksService) {}

  @Get()
  @AnyAuthenticated()
  @ApiBearerAuth(AUTH_JWT)
  @UseGuards(AuthzGuard, PermissionGuard)
  @ApiOperation({ description: 'Danh sách kênh hỗ trợ theo thứ tự hiển thị (FE tự vẽ QR từ url).' })
  list() {
    return this.links.list();
  }

  @RequirePermissions('system-setting:update')
  @Put()
  @ApiBearerAuth(AUTH_JWT)
  @UseGuards(AuthzGuard, PermissionGuard)
  @ApiOperation({
    description: 'Thay toàn bộ danh sách (thêm/sửa/xoá/đổi thứ tự). Tối đa 6, link http/https, không trùng.',
  })
  replace(@Body() dto: ReplaceSupportLinksRequest, @CurrentActor() actor: RequestActor) {
    return this.links.replaceAll(dto.items, actor);
  }
}
