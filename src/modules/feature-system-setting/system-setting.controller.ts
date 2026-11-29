import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../feature-auth/permission/guards/permission.guard';
import { DqgSettingsService } from './dqg-settings.service';
import { DqgSettingsResponse } from './dtos/dqg-settings.response';
import { UpdateDqgSettingsRequest } from './dtos/update-dqg-settings.request';
import { OcrSettingsResponse } from './dtos/ocr-settings.response';
import { UpdateOcrSettingsRequest } from './dtos/update-ocr-settings.request';
import { OcrSettingsService } from './ocr-settings.service';

/** Cấu hình toàn hệ thống: quyền `system-setting:*` mặc định chỉ SUPER_ADMIN có. */
@Controller('system-settings')
@ApiTags('SystemSetting')
@ApiBearerAuth(AUTH_JWT)
@UseGuards(AuthzGuard, PermissionGuard)
export class SystemSettingController {
  constructor(
    private readonly ocrSettings: OcrSettingsService,
    private readonly dqgSettings: DqgSettingsService,
  ) {}

  @RequirePermissions('system-setting:read')
  @Get('ocr')
  @ApiOperation({
    description:
      'Cấu hình OCR đang dùng. API key chỉ trả cờ đã cấu hình. Chưa seed → SYSTEM_SETTINGS_NOT_SEEDED (1622).',
  })
  @ApiOkResponse({ type: OcrSettingsResponse })
  getOcr() {
    return this.ocrSettings.get();
  }

  @RequirePermissions('system-setting:update')
  @Patch('ocr')
  @ApiOperation({
    description:
      'Sửa cấu hình OCR, gửi trường nào cập nhật trường đó; không nhận `null`. API key chỉ ghi. Đổi ' +
      '`extraction.baseUrl` phải gửi kèm `extraction.apiKey`. Chưa seed → SYSTEM_SETTINGS_NOT_SEEDED (1622).',
  })
  @ApiOkResponse({ type: OcrSettingsResponse })
  updateOcr(@Body() dto: UpdateOcrSettingsRequest, @CurrentActor() actor: RequestActor) {
    return this.ocrSettings.update(dto, actor);
  }

  @RequirePermissions('system-setting:read')
  @Get('dqg')
  @ApiOperation({
    description:
      'Cấu hình liên thông CSDL Dược (URL, số luồng tải, RPS) + `secretKeyConfigured` (env DQG_SECRET_KEY; không trả ' +
      'giá trị khoá). Chưa seed → SYSTEM_SETTINGS_NOT_SEEDED (1622).',
  })
  @ApiOkResponse({ type: DqgSettingsResponse })
  getDqg() {
    return this.dqgSettings.get();
  }

  @RequirePermissions('system-setting:update')
  @Patch('dqg')
  @ApiOperation({
    description:
      'Sửa `sourceUrl` (http/https), `syncConcurrency` (1-10), `syncRps` (1-50); gửi trường nào cập nhật trường đó. ' +
      'Có hiệu lực không cần restart (cache tối đa 30 s). Không sửa được khoá bí mật.',
  })
  @ApiOkResponse({ type: DqgSettingsResponse })
  updateDqg(@Body() dto: UpdateDqgSettingsRequest, @CurrentActor() actor: RequestActor) {
    return this.dqgSettings.update(dto, actor);
  }
}
