import { Body, Controller, Get, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import type { JwtUser } from '../../feature-auth/authz/types/authz.types';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { PriceRowsQuery, SetGeneralPriceRequest } from './dtos/price-book-rows.request';
import { PriceBookRowsService } from './price-book-rows.service';

/** Thiết lập giá chung. Cả 3 route chỉ vai trò toàn chuỗi (ADMIN, SUPER_ADMIN); vai trò khác → 403. */
@Controller('price-book')
@ApiTags('PriceBook')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({ status: 400, description: 'Mã lỗi: INVALID_REFERENCE (1602) — đơn vị không thuộc hàng' })
@ApiResponse({ status: 403, description: 'Mã lỗi: PERMISSION_DENIED — không phải vai trò toàn chuỗi' })
@UseGuards(AuthzGuard, PermissionGuard)
export class PriceBookController {
  constructor(private readonly rowsService: PriceBookRowsService) {}

  @RequirePermissions('product:read')
  @Get('rows')
  @ApiOperation({
    description:
      'Trang dòng giá: mỗi dòng một (hàng, đơn vị) gồm drugId, unitId, code, name, unitName, factor, generalPrice. Trả {items, total, page, pageSize}.',
  })
  rows(@Query() query: PriceRowsQuery, @CurrentUser() user: JwtUser) {
    return this.rowsService.listRows(query, user);
  }

  @RequirePermissions('product:read')
  @Get('grouped-rows')
  @ApiOperation({ description: 'Phân trang theo thuốc khớp bộ lọc, kèm tất cả đơn vị bán của từng thuốc.' })
  groupedRows(@Query() query: PriceRowsQuery, @CurrentUser() user: JwtUser) {
    return this.rowsService.listGroupedRows(query, user);
  }

  @RequirePermissions('price-book:update')
  @Put('general-price')
  @ApiOperation({ description: 'Sửa giá chung (product_units.salePrice), tối thiểu 1 đồng. Ghi nhật ký.' })
  setGeneralPrice(@Body() dto: SetGeneralPriceRequest, @CurrentActor() actor: RequestActor) {
    return this.rowsService.setGeneralPrice(dto, actor);
  }
}
