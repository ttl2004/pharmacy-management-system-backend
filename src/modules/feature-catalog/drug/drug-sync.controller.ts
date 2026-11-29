import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { DrugSyncRunService } from './drug-sync-run.service';
import { CreateDrugSyncRequest, DrugSyncRunsQuery } from './dtos/drug-sync.request';

/** Đồng bộ danh mục thuốc từ CSDL Dược chạy nền: tạo run, xem tiến độ / lịch sử, huỷ. Chỉ `drug:sync` (SUPER_ADMIN). */
@Controller('drug/sync')
@ApiTags('Drug sync')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({
  status: 400,
  description: 'Mã lỗi: RECORD_NOT_FOUND (1600), DRUG_SYNC_IN_PROGRESS (1608, đang có run chưa kết thúc)',
})
@UseGuards(AuthzGuard, PermissionGuard)
@RequirePermissions('drug:sync')
export class DrugSyncController {
  constructor(private readonly runs: DrugSyncRunService) {}

  @Post()
  @HttpCode(202)
  @ApiOperation({
    description:
      'Tạo run đồng bộ chạy nền (FULL / INCREMENTAL / UNITS), trả `{ runId }` ngay. `limit` chỉ để thử (không chuyển ' +
      'INACTIVE). Đang có run QUEUED/FETCHING/APPLYING thì 1608. Theo dõi bằng `GET /drug/sync/runs/:id`.',
  })
  create(@Body() dto: CreateDrugSyncRequest, @CurrentActor() actor: RequestActor) {
    return this.runs.create(dto, actor.user.userId);
  }

  @Get('runs')
  @ApiOperation({ description: 'Lịch sử run đồng bộ, mới nhất trước.' })
  list(@Query() query: DrugSyncRunsQuery) {
    return this.runs.list(query);
  }

  // Khai báo trước `runs/:id` để `current` không bị coi là id.
  @Get('runs/current')
  @ApiOperation({ description: 'Run đang chạy (QUEUED/FETCHING/APPLYING), không có thì `null`.' })
  current() {
    return this.runs.current();
  }

  @Get('runs/:id')
  @ApiOperation({ description: 'Chi tiết / tiến độ một run (FE poll 3 s khi đang chạy).' })
  detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.runs.get(id);
  }

  @Post('runs/:id/cancel')
  @HttpCode(200)
  @ApiOperation({
    description: 'Huỷ run chưa kết thúc; worker dừng ở lần kiểm kế tiếp. Run đã kết thúc trả nguyên trạng.',
  })
  cancel(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.runs.cancel(id);
  }
}
