import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { AnyAuthenticated, RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { SafetyCheckService } from '../../feature-safety/safety-check.service';
import { AssistantToolGuard, type AssistantToolRequest } from './assistant-tool.guard';
import { AssistantToolsService } from './assistant-tools.service';
import { CustomerHealthProfileService } from './customer-health/customer-health-profile.service';
import {
  CustomerHealthToolRequest,
  FindProductToolRequest,
  InteractionCheckToolRequest,
  StockLookupToolRequest,
  SuggestDrugToolRequest,
} from './dtos/assistant-tools.request';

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
    private readonly customerHealthProfile: CustomerHealthProfileService,
  ) {}

  @Post('tim-san-pham')
  @HttpCode(200)
  @RequirePermissions('stock:read', 'product:read')
  findProducts(@Body() body: FindProductToolRequest, @CurrentActor() actor: RequestActor) {
    return this.tools.findProducts(body.tuKhoa, actor);
  }

  @Post('de-xuat-thuoc')
  @HttpCode(200)
  @RequirePermissions('stock:read', 'product:read')
  suggestDrugs(@Body() body: SuggestDrugToolRequest, @CurrentActor() actor: RequestActor) {
    return this.tools.suggestDrugs(body.hoatChat, body.tranhHoatChat ?? [], actor);
  }

  @Post('xem-ton-kho')
  @HttpCode(200)
  @RequirePermissions('stock:read')
  stockOf(@Body() body: StockLookupToolRequest, @CurrentActor() actor: RequestActor) {
    return this.tools.stockOf(body.productId, actor);
  }

  /** Hồ sơ khách được `@` ở lượt này (khách lấy từ vé). Thiếu `health-record:read` thì PermissionGuard chặn. */
  @Post('xem-ho-so-khach')
  @HttpCode(200)
  @RequirePermissions('health-record:read')
  customerHealth(
    @Body() body: CustomerHealthToolRequest,
    @CurrentActor() actor: RequestActor,
    @Req() request: AssistantToolRequest,
  ) {
    const customer = request.assistantCustomer;
    if (!customer) {
      throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Chưa @ khách hàng nào trong câu hỏi' });
    }
    return this.customerHealthProfile.build(actor, customer, body.cart);
  }

  @Post('kiem-tra-tuong-tac')
  @HttpCode(200)
  @AnyAuthenticated()
  checkInteractions(@Body() body: InteractionCheckToolRequest) {
    return this.safety.check(body.productIds);
  }
}
