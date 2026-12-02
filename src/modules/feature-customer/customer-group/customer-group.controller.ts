import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { CustomerGroupService } from './customer-group.service';
import { CreateCustomerGroupRequest, CustomerGroupQuery, UpdateCustomerGroupRequest } from './dtos/customer-group.request';

@Controller('customer-group')
@ApiTags('Customer group')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({ status: 400, description: 'Mã lỗi: RECORD_NOT_FOUND (1600), INVALID_REFERENCE (1602)' })
@ApiResponse({ status: 409, description: 'DUPLICATE_CODE (1601): tên nhóm đã có trong chi nhánh' })
@UseGuards(AuthzGuard, PermissionGuard)
export class CustomerGroupController {
  constructor(private readonly service: CustomerGroupService) {}

  @RequirePermissions('customer:read')
  @Get()
  @ApiOperation({
    description:
      'Nhóm khách của chi nhánh. Nhân viên chi nhánh bị khoá vào chi nhánh mình; ADMIN gửi `branchId` để xem một chi nhánh, bỏ trống = mọi chi nhánh. Mỗi dòng `{ id, name, note, branchId, branchName }`.',
  })
  list(@Query() query: CustomerGroupQuery, @CurrentActor() actor: RequestActor) {
    return this.service.list(query, actor);
  }

  @RequirePermissions('customer:create')
  @Post()
  @ApiOperation({ description: 'Tạo nhóm cho một chi nhánh. Tên duy nhất trong chi nhánh, trùng -> 409.' })
  create(@Body() dto: CreateCustomerGroupRequest, @CurrentActor() actor: RequestActor) {
    return this.service.create(dto, actor);
  }

  @RequirePermissions('customer:update')
  @Put(':id')
  @ApiOperation({ description: 'Sửa tên/ghi chú nhóm (gửi `note` null hoặc rỗng để xoá). Nhóm ngoài phạm vi chi nhánh -> 1600.' })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateCustomerGroupRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.service.update(id, dto, actor);
  }

  @RequirePermissions('customer:delete')
  @Delete(':id')
  @ApiOperation({ description: 'Xoá nhóm; khách đang thuộc nhóm được đưa về chưa phân nhóm.' })
  remove(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.service.remove(id, actor);
  }
}
