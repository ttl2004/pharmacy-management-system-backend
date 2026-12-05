import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../feature-auth/permission/guards/permission.guard';
import { AssistantDislikedService } from './assistant-disliked.service';
import { AssistantStatsService } from './assistant-stats.service';
import { AssistantDislikedQuery, AssistantStatsQuery } from './dtos/assistant-stats.query';

/** Thống kê chatbot cho quản trị: số liệu toàn hệ thống, không theo chi nhánh. */
@Controller('assistant/stats')
@ApiTags('Assistant')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({ status: 403, description: '1500 thiếu quyền assistant-usage:read' })
@ApiResponse({ status: 400, description: '1002 khoảng ngày sai hoặc quá 366 ngày' })
@UseGuards(AuthzGuard, PermissionGuard)
export class AssistantStatsController {
  constructor(
    private readonly statsService: AssistantStatsService,
    private readonly dislikedService: AssistantDislikedService,
  ) {}

  @RequirePermissions('assistant-usage:read')
  @Get()
  @ApiOperation({ summary: 'Chi phí, token, số cuộc trò chuyện và đánh giá: tổng, theo ngày, model, người dùng' })
  stats(@Query() query: AssistantStatsQuery) {
    return this.statsService.stats(query);
  }

  @RequirePermissions('assistant-usage:read')
  @Get('disliked')
  @ApiOperation({ summary: 'Câu trả lời bị đánh giá xấu (mới nhất trước), kèm câu hỏi và nguồn của lượt đó' })
  disliked(@Query() query: AssistantDislikedQuery) {
    return this.dislikedService.list(query);
  }
}
