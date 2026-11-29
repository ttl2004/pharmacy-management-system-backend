import { Controller, Get, ParseBoolPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { NationalUnitService } from './national-unit.service';

@Controller('national-units')
@ApiTags('National unit')
@ApiBearerAuth(AUTH_JWT)
@UseGuards(AuthzGuard, PermissionGuard)
export class NationalUnitController {
  constructor(private readonly service: NationalUnitService) {}

  @RequirePermissions('unit:read')
  @Get()
  @ApiQuery({ name: 'includeInactive', required: false, type: Boolean })
  @ApiOperation({
    description: 'Đơn vị tính CSDL Dược (không phân trang) kèm đơn vị nội bộ đã ghép và số thuốc dùng mã.',
  })
  list(@Query('includeInactive', new ParseBoolPipe({ optional: true })) includeInactive?: boolean) {
    return this.service.list(includeInactive ?? false);
  }

  @RequirePermissions('unit:read')
  @Get('suggestions')
  @ApiOperation({ description: 'Gợi ý ghép mã quốc gia cho mọi đơn vị nội bộ chưa xoá, theo tên chuẩn hoá bỏ dấu.' })
  suggestions() {
    return this.service.suggestions();
  }
}
