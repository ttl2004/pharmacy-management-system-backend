import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { CustomerListService } from './customer-list.service';
import { CustomerService } from './customer.service';
import {
  CreateCustomerRequest,
  LinkBranchRequest,
  UpdateBranchProfileRequest,
  UpdateCustomerRequest,
} from './dtos/customer.request';
import {
  CustomerBranchQuery,
  CustomerLookupQuery,
  CustomerOrdersQuery,
  CustomerQuery,
  CustomerSearchQuery,
} from './dtos/customer.query';

@Controller('customer')
@ApiTags('Customer')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({
  status: 400,
  description: 'Mã lỗi: RECORD_NOT_FOUND (1600), DUPLICATE_CODE (1601), INVALID_REFERENCE (1602)',
})
@ApiResponse({
  status: 409,
  description:
    'CUSTOMER_PHONE_EXISTS (1900, `details` = { id, code, name, isActive, isDeleted } của khách đã giữ SĐT), CUSTOMER_IN_USE (1901, `details.orderCount`)',
})
@UseGuards(AuthzGuard, PermissionGuard)
export class CustomerController {
  constructor(
    private readonly customerService: CustomerService,
    private readonly customerList: CustomerListService,
  ) {}

  @RequirePermissions('customer:read')
  @Get()
  @ApiOperation({
    description:
      'Danh sách khách của chi nhánh (khách có dòng liên kết chi nhánh) kèm totalSales (đơn COMPLETED của chi nhánh) và summary. Nhân viên chi nhánh bị khoá vào chi nhánh mình; ADMIN bỏ `branchId` = xem toàn chuỗi (groupId, groupName, note = null).',
  })
  list(@Query() query: CustomerQuery, @CurrentActor() actor: RequestActor) {
    return this.customerList.list(query, actor);
  }

  // Các đường tĩnh (search, lookup, creators) khai trước `:id` để không bị hiểu là id khách.
  @RequirePermissions('customer:read')
  @Get('search')
  @ApiOperation({ description: 'Ô tìm khách ở POS: tên hoặc một phần SĐT, chỉ khách đã liên kết chi nhánh làm việc. Tối đa 20 dòng.' })
  search(@Query() query: CustomerSearchQuery, @CurrentActor() actor: RequestActor) {
    return this.customerList.search(query, actor);
  }

  @RequirePermissions('customer:read')
  @Get('lookup')
  @ApiOperation({
    description:
      'Khớp TRỌN SĐT trong pool chung. Trả `{ customer, linkedToBranch }`; không có khách -> `{ customer: null, linkedToBranch: false }`. Chưa liên kết chi nhánh thì `customer` chỉ còn mã, tên, SĐT, trạng thái. Khách đã xoá giữ SĐT -> 409 CUSTOMER_PHONE_EXISTS.',
  })
  async lookup(@Query() query: CustomerLookupQuery, @CurrentActor() actor: RequestActor) {
    const found = await this.customerService.findByExactPhone(query.phone, actor, query.branchId);
    return found ?? { customer: null, linkedToBranch: false };
  }

  @RequirePermissions('customer:read')
  @Get('creators')
  @ApiOperation({ description: 'Người đã tạo khách trong phạm vi, cho bộ lọc "Người tạo".' })
  creators(@Query() query: CustomerBranchQuery, @CurrentActor() actor: RequestActor) {
    return this.customerList.creators(query, actor);
  }

  @RequirePermissions('customer:read')
  @Get(':id')
  @ApiOperation({ description: 'Chi tiết khách (cùng dạng dòng danh sách). Chỉ khi chi nhánh đã liên kết với khách, hoặc ADMIN toàn chuỗi; ngoài ra 1600.' })
  detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: CustomerBranchQuery,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.customerList.getDetail(id, actor, query.branchId);
  }

  @RequirePermissions('order:read')
  @Get(':id/orders')
  @ApiOperation({ description: 'Đơn của khách ở chi nhánh đang xem; ADMIN toàn chuỗi không chọn chi nhánh thì lấy tất cả.' })
  orders(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: CustomerOrdersQuery,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.customerList.orders(id, query, actor);
  }

  @RequirePermissions('customer:create')
  @Post()
  @ApiOperation({
    description:
      'Tạo khách và gắn vào chi nhánh. `phone` bắt buộc, duy nhất toàn chuỗi: đã có -> 409 CUSTOMER_PHONE_EXISTS kèm khách đó (xem link-branch). `code` bỏ trống = KH + 6 số.',
  })
  create(@Body() dto: CreateCustomerRequest, @CurrentActor() actor: RequestActor) {
    return this.customerService.create(dto, actor);
  }

  @RequirePermissions('customer:create')
  @Post(':id/link-branch')
  @ApiOperation({ description: 'Gắn khách đã có trong pool vào chi nhánh (dùng sau khi tạo trùng SĐT nhận 409).' })
  linkBranch(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LinkBranchRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.customerService.linkBranch(id, dto, actor);
  }

  @RequirePermissions('customer:update')
  @Put(':id')
  @ApiOperation({ description: 'Sửa thông tin chung. Đổi `phone` cần thêm quyền customer:manage. Gửi null/rỗng để xoá trường tuỳ chọn.' })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateCustomerRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.customerService.update(id, dto, actor);
  }

  @RequirePermissions('customer:update')
  @Put(':id/branch-profile')
  @ApiOperation({ description: 'Nhóm và ghi chú của khách tại một chi nhánh. `groupId` phải thuộc đúng chi nhánh đó.' })
  updateBranchProfile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateBranchProfileRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.customerService.updateBranchProfile(id, dto, actor);
  }

  @RequirePermissions('customer:manage')
  @Post(':id/activate')
  @ApiOperation({ description: 'Bật lại khách đã ngừng hoạt động.' })
  activate(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.customerService.setStatus(id, true, actor);
  }

  @RequirePermissions('customer:manage')
  @Post(':id/deactivate')
  @ApiOperation({ description: 'Ngừng hoạt động (khách vẫn giữ SĐT).' })
  deactivate(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.customerService.setStatus(id, false, actor);
  }

  @RequirePermissions('customer:delete')
  @Delete(':id')
  @ApiOperation({ description: 'Xoá cứng (giải phóng SĐT) khi khách chưa có đơn. Khách đã có đơn -> 409 CUSTOMER_IN_USE (chỉ được ngừng hoạt động).' })
  remove(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.customerService.remove(id, actor);
  }
}
