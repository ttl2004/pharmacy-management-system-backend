import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../feature-auth/permission/guards/permission.guard';
import { DqgTransactionService } from './dqg-transaction.service';
import { DqgTransactionsQuery } from './dtos/dqg-transaction.request';

@Controller('integrations/dqg/transactions')
@ApiTags('DQG')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({
  status: 400,
  description:
    'Mã lỗi: RECORD_NOT_FOUND (1600), BRANCH_ACCESS_DENIED (1506), INVALID_DOCUMENT_STATE (1701), DRUG_SOURCE_UNAVAILABLE',
})
@UseGuards(AuthzGuard, PermissionGuard)
export class DqgTransactionController {
  constructor(private readonly transactions: DqgTransactionService) {}

  @RequirePermissions('dqg:read')
  @Get()
  @ApiOperation({
    description:
      'Nhật ký liên thông (phiếu nhập/xuất/kiểm kho gửi CSDL Dược), mới nhất trước, không kèm payload. Lọc `branchId`, ' +
      '`status`, `docType`, `docId`, `from`/`to`; `search` theo mã chứng từ hoặc mã giao dịch.',
  })
  list(@Query() query: DqgTransactionsQuery, @CurrentActor() actor: RequestActor) {
    return this.transactions.list(query, actor);
  }

  // Khai báo trước `:id` cho rõ thứ tự (POST nên không đụng `GET :id`).
  @RequirePermissions('dqg:connect')
  @Post('scan')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Chạy ngay một lượt quét sổ kho + một lượt gửi + một lượt hỏi trạng thái, kể cả khi `DQG_SUBMIT_ENABLED=false`. ' +
      'Chỉ vai trò toàn chuỗi.',
  })
  scan(@CurrentActor() actor: RequestActor) {
    return this.transactions.scan(actor);
  }

  @RequirePermissions('dqg:read')
  @Get(':id')
  @ApiOperation({ description: 'Chi tiết một phiếu. `payloadSnapshot` chỉ có với vai trò toàn chuỗi.' })
  detail(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.transactions.detail(id, actor);
  }

  @RequirePermissions('dqg:write')
  @Post(':id/send')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Gửi lại phiếu đã có kết quả cuối hoặc bị bỏ qua (đặt PENDING). Phiếu đang chờ gửi / chờ kết quả → 1701.',
  })
  send(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.transactions.send(id, actor);
  }

  @RequirePermissions('dqg:read')
  @Post(':id/check')
  @HttpCode(200)
  @ApiOperation({ description: 'Hỏi trạng thái ngay một phiếu đang chờ kết quả từ CSDL Dược.' })
  check(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.transactions.check(id, actor);
  }
}
