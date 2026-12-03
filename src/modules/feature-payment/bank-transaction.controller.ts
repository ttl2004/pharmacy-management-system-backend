import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../feature-auth/permission/guards/permission.guard';
import { BankTransactionService } from './bank-transaction.service';
import { BankTransactionQuery, ResolveBankTransactionRequest } from './dtos/bank-transaction.request';

@Controller('bank-transactions')
@ApiTags('Payment')
@ApiBearerAuth(AUTH_JWT)
@UseGuards(AuthzGuard, PermissionGuard)
export class BankTransactionController {
  constructor(private readonly transactions: BankTransactionService) {}

  @RequirePermissions('system-setting:read')
  @Get()
  list(@Query() query: BankTransactionQuery) {
    return this.transactions.list(query);
  }

  @RequirePermissions('system-setting:update')
  @Patch(':id/resolve')
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResolveBankTransactionRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.transactions.resolve(id, dto.note?.trim() || undefined, actor);
  }
}
