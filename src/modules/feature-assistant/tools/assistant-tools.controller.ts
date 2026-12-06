import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AnyAuthenticated, RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { SafetyCheckService } from '../../feature-safety/safety-check.service';
import { AssistantToolGuard } from './assistant-tool.guard';
import { AssistantToolsService } from './assistant-tools.service';
import { FindProductToolRequest, InteractionCheckToolRequest, StockLookupToolRequest } from './dtos/assistant-tools.request';

/**
 * Đường nội bộ cho RAG gọi công cụ (khoá nội bộ + vé của người hỏi). Nginx công khai chặn `/internal/`.
 * Không gắn throttler của chat: một câu hỏi có thể gọi nhiều công cụ, số lần đã bị RAG giới hạn.
 */
@Controller('internal/assistant-tools')
@ApiExcludeController()
@UseGuards(AssistantToolGuard, PermissionGuard)
export class AssistantToolsController {
  constructor(
    private readonly tools: AssistantToolsService,
    private readonly safety: SafetyCheckService,
  ) {}

  @Post('tim-san-pham')
  @HttpCode(200)
  @RequirePermissions('stock:read', 'product:read')
  findProducts(@Body() body: FindProductToolRequest, @CurrentActor() actor: RequestActor) {
    return this.tools.findProducts(body.tuKhoa, actor);
  }

  @Post('xem-ton-kho')
  @HttpCode(200)
  @RequirePermissions('stock:read')
  stockOf(@Body() body: StockLookupToolRequest, @CurrentActor() actor: RequestActor) {
    return this.tools.stockOf(body.productId, actor);
  }

  @Post('kiem-tra-tuong-tac')
  @HttpCode(200)
  @AnyAuthenticated()
  checkInteractions(@Body() body: InteractionCheckToolRequest) {
    return this.safety.check(body.productIds);
  }
}
