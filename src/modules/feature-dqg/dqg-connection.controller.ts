import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../feature-auth/permission/guards/permission.guard';
import { DqgConnectionService } from './dqg-connection.service';
import { ConnectDqgBranchRequest, UpdateDqgChainPasswordRequest } from './dtos/dqg-connection.request';

@Controller('integrations/dqg')
@ApiTags('DQG')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({
  status: 400,
  description:
    'Mã lỗi: HTTP_BAD_REQUEST (1002), RECORD_NOT_FOUND (1600), BRANCH_ACCESS_DENIED (1506), ' +
    'DQG_LOGIN_FAILED (1620), DQG_CHAIN_ACCOUNT_EXISTS (1621), DRUG_SOURCE_UNAVAILABLE',
})
@UseGuards(AuthzGuard, PermissionGuard)
export class DqgConnectionController {
  constructor(private readonly connections: DqgConnectionService) {}

  @RequirePermissions('dqg:read')
  @Get('connections')
  @ApiOperation({
    description:
      'Kết nối CSDL Dược của mọi chi nhánh chưa xoá (vai trò theo chi nhánh chỉ thấy chi nhánh mình), tài khoản chuỗi ' +
      '(chỉ vai trò toàn chuỗi) và số hàng thuốc chưa ghép mã. Không bao giờ trả mật khẩu.',
  })
  list(@CurrentActor() actor: RequestActor) {
    return this.connections.list(actor);
  }

  // Khai báo trước `connections/:branchId` cho rõ thứ tự (khác method nên không đụng nhau).
  @RequirePermissions('dqg:connect')
  @Put('connections/chain-account')
  @ApiOperation({ description: 'Đổi mật khẩu tài khoản chuỗi: đăng nhập thử bằng mật khẩu mới rồi mới lưu.' })
  async changeChainPassword(@Body() dto: UpdateDqgChainPasswordRequest, @CurrentActor() actor: RequestActor) {
    await this.connections.updateChainPassword(dto.password, actor);
  }

  @RequirePermissions('dqg:connect')
  @Post('connections/:branchId')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Kết nối / sửa thiết lập / kết nối lại chi nhánh. Chỉ retail hoặc chain, số GCN bắt buộc. Đăng nhập thử lỗi → ' +
      '1620. Lần đầu có `pushOpeningBalance` tạo phiếu tồn đầu (kho trống → không tạo, `openingBalanceSkippedEmpty`); đã từng gửi tồn đầu → `openingBalanceAlreadySent`.',
  })
  connect(
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @Body() dto: ConnectDqgBranchRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.connections.connect(branchId, dto, actor);
  }

  @RequirePermissions('dqg:connect')
  @Delete('connections/:branchId')
  @ApiOperation({ description: 'Ngắt kết nối chi nhánh: ngừng gửi phiếu, giữ lịch sử và mốc tồn đầu đã gửi.' })
  disconnect(@Param('branchId', new ParseUUIDPipe()) branchId: string, @CurrentActor() actor: RequestActor) {
    return this.connections.disconnect(branchId, actor);
  }

  @RequirePermissions('dqg:read')
  @Get('status')
  @ApiOperation({ description: 'Tóm tắt liên thông: chế độ, số thuốc chưa ghép, số phiếu chờ gửi / bị từ chối.' })
  status(@CurrentActor() actor: RequestActor) {
    return this.connections.status(actor);
  }
}
