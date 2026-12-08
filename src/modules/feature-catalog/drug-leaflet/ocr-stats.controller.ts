import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { OcrStatsQuery } from './dtos/ocr-stats.query';
import { OcrStatsService } from './ocr-stats.service';

/** Thống kê chi phí OCR cho quản trị: số liệu toàn hệ thống, không theo chi nhánh. */
@Controller('ocr/stats')
@ApiTags('OCR')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({ status: 403, description: '1500 thiếu quyền ocr-usage:read' })
@ApiResponse({ status: 400, description: '1002 khoảng ngày sai hoặc quá 366 ngày' })
@UseGuards(AuthzGuard, PermissionGuard)
export class OcrStatsController {
  constructor(private readonly statsService: OcrStatsService) {}

  @RequirePermissions('ocr-usage:read')
  @Get()
  @ApiOperation({ summary: 'Chi phí OCR: theo ngày, model/engine, người dùng và quỹ Vision miễn phí' })
  stats(@Query() query: OcrStatsQuery) {
    return this.statsService.stats(query);
  }
}
