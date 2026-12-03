import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../feature-auth/permission/guards/permission.guard';
import { CreatePaymentAccountRequest, UpdatePaymentAccountRequest } from './dtos/payment-account.request';
import { PaymentAccountService } from './payment-account.service';

@Controller('payment-accounts')
@ApiTags('Payment')
@ApiBearerAuth(AUTH_JWT)
@UseGuards(AuthzGuard, PermissionGuard)
export class PaymentAccountController {
  constructor(private readonly accounts: PaymentAccountService) {}

  @RequirePermissions('order:pay')
  @Get('active')
  @ApiOperation({ description: 'Tài khoản đang bật cho màn bán hàng (vẽ QR). Tài khoản mặc định đứng đầu.' })
  listActive() {
    return this.accounts.listActive();
  }

  @RequirePermissions('system-setting:read')
  @Get()
  list() {
    return this.accounts.list();
  }

  @RequirePermissions('system-setting:update')
  @Post()
  create(@Body() dto: CreatePaymentAccountRequest, @CurrentActor() actor: RequestActor) {
    return this.accounts.create(dto, actor);
  }

  @RequirePermissions('system-setting:update')
  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePaymentAccountRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.accounts.update(id, dto, actor);
  }

  @RequirePermissions('system-setting:update')
  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: RequestActor) {
    return this.accounts.remove(id, actor);
  }
}
