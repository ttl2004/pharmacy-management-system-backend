import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../feature-auth/permission/guards/permission.guard';
import { DqgTransactionService } from './dqg-transaction.service';
import { DqgCheckRequest, DqgSendRequest, DqgTransactionsQuery } from './dtos/dqg-transaction.request';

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

  // Các route cố định khai báo trước `:id` cho rõ thứ tự.
  @RequirePermissions('dqg:read')
  @Post('scan')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Làm mới danh sách: chỉ lập/cập nhật phiếu từ sổ kho, không gửi, không hỏi trạng thái. Trả `{movements, groups}`.',
  })
  scan() {
    return this.transactions.scan();
  }

  @RequirePermissions('dqg:write')
  @Post('send')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Gửi nhiều phiếu theo thứ tự tạo: `ids` (gửi đã chọn) hoặc bỏ trống = mọi phiếu chưa gửi trong phạm vi/`branchId`. ' +
      'Trả `{sent, skipped: [{id, docCode, reason}], results}`; `results` là các phiếu vừa gửi (đã tự kiểm tra một lượt).',
  })
  sendMany(@Body() dto: DqgSendRequest, @CurrentActor() actor: RequestActor) {
    return this.transactions.sendMany(dto, actor);
  }

  @RequirePermissions('dqg:read')
  @Post('check')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Kiểm tra kết quả nhiều phiếu: `ids` hoặc bỏ trống = mọi phiếu đang chờ kết quả (ACCEPTED) trong phạm vi/`branchId`. ' +
      'Trả `{checked, errors: [{id, docCode, reason}], results}`.',
  })
  checkMany(@Body() dto: DqgCheckRequest, @CurrentActor() actor: RequestActor) {
    return this.transactions.checkMany(dto, actor);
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
      'Gửi một phiếu chưa gửi / FAILED / REJECTED / ERROR / ACCEPTED quá 24 h. Trả chi tiết phiếu. Phiếu đang chờ kết quả, ' +
      'chưa đủ điều kiện (cần gửi phiếu khác trước, chưa kết nối…) → 1701 kèm lý do.',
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
