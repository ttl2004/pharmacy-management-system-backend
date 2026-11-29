import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { DrugConflictService } from './drug-conflict.service';
import { DrugConflictQuery } from './dtos/drug-conflict.query';
import { ResolveDrugConflictsRequest } from './dtos/resolve-drug-conflicts.request';

/** Xung đột giữa giá trị nhập tay và nguồn CSDL Dược. Khai báo trước `DrugController` để `conflicts` không bị `:id` bắt. */
@Controller('drug/conflicts')
@ApiTags('Drug conflict')
@ApiBearerAuth(AUTH_JWT)
@UseGuards(AuthzGuard, PermissionGuard)
export class DrugConflictController {
  constructor(private readonly service: DrugConflictService) {}

  @RequirePermissions('drug:conflict:read')
  @Get()
  @ApiOperation({ description: 'Danh sách xung đột, lọc `status`/`field`, tìm theo tên/mã/số đăng ký thuốc.' })
  list(@Query() query: DrugConflictQuery) {
    return this.service.list(query);
  }

  @RequirePermissions('drug:conflict:read')
  @Get('count')
  @ApiOperation({ description: 'Số xung đột đang PENDING (badge menu).' })
  count() {
    return this.service.count();
  }

  @RequirePermissions('drug:conflict:resolve')
  @Post('resolve')
  @HttpCode(200)
  @ApiOperation({
    description: 'Duyệt 1-200 xung đột: KEEP_LOCAL giữ giá trị hiện tại, TAKE_SOURCE lấy giá trị nguồn. Dòng không còn PENDING bị bỏ qua.',
  })
  resolve(@Body() dto: ResolveDrugConflictsRequest, @CurrentActor() actor: RequestActor) {
    return this.service.resolve(dto, actor);
  }
}
