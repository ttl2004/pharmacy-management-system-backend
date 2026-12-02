import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { CustomerAddressService } from './customer-address.service';
import { CreateCustomerAddressRequest, UpdateCustomerAddressRequest } from './dtos/customer-address.request';

@ApiTags('Customer address')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({ status: 400, description: 'RECORD_NOT_FOUND (1600): khách/địa chỉ không có hoặc khách ngoài phạm vi chi nhánh' })
@UseGuards(AuthzGuard, PermissionGuard)
@Controller()
export class CustomerAddressController {
  constructor(private readonly service: CustomerAddressService) {}

  @RequirePermissions('customer:read')
  @Get('customer/:id/address')
  @ApiOperation({ description: 'Địa chỉ nhận hàng của khách (dùng chung toàn chuỗi), cũ nhất trước. Khách phải nằm trong phạm vi chi nhánh của người gọi.' })
  list(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.service.list(id, actor);
  }

  @RequirePermissions('customer:update')
  @Post('customer/:id/address')
  @ApiOperation({ description: 'Thêm địa chỉ nhận hàng cho khách.' })
  create(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateCustomerAddressRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.service.create(id, dto, actor);
  }

  @RequirePermissions('customer:update')
  @Put('customer-address/:id')
  @ApiOperation({ description: 'Sửa địa chỉ (chỉ các trường gửi lên).' })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateCustomerAddressRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.service.update(id, dto, actor);
  }

  @RequirePermissions('customer:update')
  @Delete('customer-address/:id')
  @ApiOperation({ description: 'Xoá địa chỉ.' })
  remove(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.service.remove(id, actor);
  }
}
