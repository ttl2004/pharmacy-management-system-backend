import { Throttle } from '@nestjs/throttler';
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { UserThrottlerGuard } from 'src/common/guards/user-throttler.guard';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../feature-auth/permission/guards/permission.guard';
import { DqgConnectionService } from './dqg-connection.service';
import {
  ConnectDqgBranchRequest,
  TestDqgChainAccountRequest,
  UpdateDqgChainAccountRequest,
} from './dtos/dqg-connection.request';

@Controller('integrations/dqg')
@ApiTags('DQG')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({
  status: 400,
  description:
    'Mã lỗi: HTTP_BAD_REQUEST (1002), RECORD_NOT_FOUND (1600), BRANCH_ACCESS_DENIED (1506), ' +
    'DQG_LOGIN_FAILED (1620), DQG_CHAIN_ACCOUNT_EXISTS (1621), DQG_CHAIN_ACCOUNT_IN_FLIGHT (1627), DQG_CHAIN_ACCOUNT_MISSING (1628), DQG_CHAIN_USERNAME_MISMATCH (1629), DQG_CHAIN_ACCOUNT_IN_USE (1630), ' +
    'PERMISSION_DENIED (1500, thao tác ghi kết nối chỉ SUPER_ADMIN), DRUG_SOURCE_UNAVAILABLE',
})
@UseGuards(AuthzGuard, PermissionGuard)
export class DqgConnectionController {
  constructor(private readonly connections: DqgConnectionService) {}

  @RequirePermissions('dqg:read')
  @Get('connections')
  @ApiOperation({
    description:
      'Kết nối CSDL Dược của mọi chi nhánh chưa xoá (vai trò theo chi nhánh chỉ thấy chi nhánh mình), tài khoản chuỗi ' +
      '(chỉ vai trò toàn chuỗi) và số hàng thuốc chưa ghép mã. `canManage` = người gọi là SUPER_ADMIN (được kết nối / sửa). `chainAccount` null khi chưa có tài khoản chuỗi; `chainAccount.username` (đầy đủ) chỉ có khi `canManage`. ' +
      'Không bao giờ trả mật khẩu.',
  })
  list(@CurrentActor() actor: RequestActor) {
    return this.connections.list(actor);
  }

  // Khai báo trước `connections/:branchId` cho rõ thứ tự (khác method nên không đụng nhau).
  @RequirePermissions('dqg:connect')
  @Put('connections/chain-account')
  // Mỗi lần lưu gọi verifyLogin lên CSDL Dược: tối đa 10 lần/phút theo người dùng (guard đứng sau AuthzGuard của class).
  @UseGuards(UserThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiResponse({ status: 429, description: 'Lưu tài khoản chuỗi quá 10 lần/phút' })
  @ApiOperation({
    description:
      'Đặt / đổi tài khoản cơ sở chính (chỉ SUPER_ADMIN): chưa có thì tạo mới; đã có thì theo `mode`: `password` (khác tên hiện tại → 1629) hoặc `switch` (trùng tên = đổi mật khẩu). Đăng nhập thử lỗi → 1620. Trùng tên tài khoản khác → 1621. Khác tên đăng nhập mà còn phiếu ' +
      'chờ kết quả → 1627. Trả `chainAccount` mới.',
  })
  changeChainAccount(@Body() dto: UpdateDqgChainAccountRequest, @CurrentActor() actor: RequestActor) {
    return this.connections.updateChainAccount(dto, actor);
  }

  @RequirePermissions('dqg:connect')
  @Delete('connections/chain-account')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Xoá tài khoản cơ sở chính đã lưu trong hệ thống (chỉ SUPER_ADMIN); KHÔNG đụng tới tài khoản trên CSDL Dược. Còn chi nhánh đang kết nối bằng tài khoản này → 1630 (`details.branchCount`); còn phiếu chờ kết quả → 1627; chưa có tài khoản → 1628.',
  })
  deleteChainAccount(@CurrentActor() actor: RequestActor) {
    return this.connections.deleteChainAccount(actor);
  }

  @RequirePermissions('dqg:connect')
  @Post('connections/chain-account/test')
  @HttpCode(200)
  // Tối đa 5 lần/phút theo người dùng (guard này phải đứng sau AuthzGuard của class); quá giới hạn → HTTP 429.
  @UseGuards(UserThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiResponse({ status: 429, description: 'Kiểm tra đăng nhập quá 5 lần/phút' })
  @ApiOperation({
    description:
      'Kiểm tra đăng nhập CSDL Dược bằng tên đăng nhập + mật khẩu (chỉ SUPER_ADMIN), không lưu, không cần số GCN. ' +
      'Thành công → `{ ok: true }`; sai thông tin → 1620; CSDL Dược lỗi/không kết nối được → DRUG_SOURCE_UNAVAILABLE.',
  })
  testChainAccount(@Body() dto: TestDqgChainAccountRequest, @CurrentActor() actor: RequestActor) {
    return this.connections.testChainAccount(dto, actor);
  }

  @RequirePermissions('dqg:connect')
  @Post('connections/:branchId')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Kết nối / sửa thiết lập / kết nối lại chi nhánh. Chỉ tạo mới kiểu chain (retail chỉ còn sửa được ở chi nhánh đã kết nối retail từ trước), số GCN bắt buộc. Chỉ SUPER_ADMIN; không nhận tài khoản (dùng tài khoản chuỗi ở Cài đặt, chưa có → 1628). Lần đầu có `pushOpeningBalance` tạo phiếu tồn đầu (kho trống → không tạo, `openingBalanceSkippedEmpty`); đã từng gửi tồn đầu → `openingBalanceAlreadySent`.',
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
