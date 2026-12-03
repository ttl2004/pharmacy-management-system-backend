import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { DqgMappingsQuery, DqgNationalDrugsQuery, SaveMappingRequest } from './dtos/dqg-mapping.dto';
import { DqgMappingService } from './dqg-mapping.service';

/** Ghép mã thuốc / đơn vị với CSDL Dược theo hợp đồng FE `/integrations/dqg`. "drug" ở đây là hàng hoá loại thuốc. */
@Controller('integrations/dqg')
@ApiTags('DQG mapping')
@ApiBearerAuth(AUTH_JWT)
@UseGuards(AuthzGuard, PermissionGuard)
export class DqgMappingController {
  constructor(private readonly service: DqgMappingService) {}

  @RequirePermissions('dqg:read')
  @Get('mappings')
  @ApiOperation({
    description:
      'Hàng hoá loại thuốc (chưa xoá) kèm thuốc đang gắn và mã đơn vị. `isFullyMapped` = gắn thuốc DQG + đơn vị cơ bản có mã hợp lệ (R08); `mappingProblem` = lý do chưa ghép đủ (`NO_PACKAGING` không tính vào `onlyUnmapped`). Không có `page` thì trả mảng đầy đủ.',
  })
  list(@Query() query: DqgMappingsQuery) {
    return this.service.list(query);
  }

  @RequirePermissions('dqg:read')
  @Get('mappings/:drugId/suggestions')
  @ApiOperation({ description: 'Gợi ý thuốc DQG cho hàng hoá (`drugId` = id hàng hoá): số đăng ký, rồi tên + hàm lượng.' })
  suggestions(@Param('drugId', new ParseUUIDPipe()) drugId: string) {
    return this.service.suggestions(drugId);
  }

  @RequirePermissions('dqg:read')
  @Get('national-drugs')
  @ApiOperation({ description: 'Tra thuốc DQG đang hoạt động (tối đa 50 dòng).' })
  nationalDrugs(@Query() query: DqgNationalDrugsQuery) {
    return this.service.nationalDrugs(query.q);
  }

  @RequirePermissions('dqg:read')
  @Get('national-units')
  @ApiOperation({ description: 'Đơn vị tính quốc gia đang dùng.' })
  nationalUnits() {
    return this.service.nationalUnits();
  }

  @RequirePermissions('dqg:write')
  @Put('mappings')
  @ApiOperation({
    description:
      'Gắn hàng hoá với thuốc DQG (`nationalDrugId` = mã thuốc) và đặt mã đơn vị. Kiểm R08 cho đơn vị cơ bản (lỗi 1641/1642) chỉ khi thuốc có quy cách đóng gói; thuốc CSDL chưa có quy cách thì không chặn (dòng sẽ không gửi được, lý do NO_PACKAGING).',
  })
  save(@Body() dto: SaveMappingRequest, @CurrentActor() actor: RequestActor) {
    return this.service.save(dto, actor);
  }

  @RequirePermissions('drug:sync')
  @Post('master-data/sync')
  @HttpCode(202)
  @ApiOperation({ description: 'Tạo run đồng bộ danh mục nền, trả `{ runId }`. Đang có run chạy thì 1608.' })
  sync(@CurrentActor() actor: RequestActor) {
    return this.service.syncMasterData(actor);
  }
}
