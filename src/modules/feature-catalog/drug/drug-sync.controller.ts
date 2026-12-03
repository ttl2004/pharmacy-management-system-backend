import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { DrugSyncRunService } from './drug-sync-run.service';
import {
  CreateDrugSyncRequest,
  DrugSyncRunItemsQuery,
  DrugSyncRunsQuery,
  DrugSyncRunWarningsQuery,
  DrugSyncRunWarningsResponse,
} from './dtos/drug-sync.request';

/**
 * Đồng bộ danh mục thuốc từ CSDL Dược chạy nền: tạo run, xem tiến độ / lịch sử, tạm dừng, tiếp tục, dừng.
 * Xem dùng `drug:conflict:read` (ADMIN, SUPER_ADMIN); tạo / tạm dừng / tiếp tục / dừng dùng `drug:sync` (SUPER_ADMIN).
 */
@Controller('drug/sync')
@ApiTags('Drug sync')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({
  status: 400,
  description:
    'Mã lỗi: RECORD_NOT_FOUND (1600), DRUG_SYNC_IN_PROGRESS (1608, đang có run chạy/tạm dừng), ' +
    'DRUG_SYNC_RUN_STATE_INVALID (1624, sai trạng thái để tạm dừng/tiếp tục), ' +
    'DRUG_CONFLICT_SYNC_RUNNING (1625), DRUG_CONFLICT_RUN_LOCKED (1626)',
})
@UseGuards(AuthzGuard, PermissionGuard)
export class DrugSyncController {
  constructor(private readonly runs: DrugSyncRunService) {}

  @RequirePermissions('drug:sync')
  @Post()
  @HttpCode(202)
  @ApiOperation({
    description:
      'Tạo run đồng bộ chạy nền (FULL / INCREMENTAL / UNITS), trả `{ runId }` ngay. `limit` chỉ để thử (không chuyển ' +
      'INACTIVE). Đang có run QUEUED/FETCHING/APPLYING/PAUSED thì 1608. Theo dõi bằng `GET /drug/sync/runs/:id`.',
  })
  create(@Body() dto: CreateDrugSyncRequest, @CurrentActor() actor: RequestActor) {
    return this.runs.create(dto, actor.user.userId);
  }

  @RequirePermissions('drug:conflict:read')
  @Get('runs')
  @ApiOperation({ description: 'Lịch sử run đồng bộ, mới nhất trước.' })
  list(@Query() query: DrugSyncRunsQuery) {
    return this.runs.list(query);
  }

  // Khai báo trước `runs/:id` để `current` không bị coi là id.
  @RequirePermissions('drug:conflict:read')
  @Get('runs/current')
  @ApiOperation({ description: 'Run đang mở (QUEUED/FETCHING/APPLYING/PAUSED), không có thì `null`.' })
  current() {
    return this.runs.current();
  }

  @RequirePermissions('drug:conflict:read')
  @Get('runs/:id')
  @ApiOperation({
    description:
      'Chi tiết / tiến độ một run (FE poll 3 s khi đang chạy), kèm `isLatestDrugRun`, `conflictsEditable`, ' +
      '`conflictLockReason`, `pendingConflicts`, `children`, `itemsPurged`, `unmappedUnits`.',
  })
  detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.runs.get(id);
  }

  @RequirePermissions('drug:conflict:read')
  @Get('runs/:id/items')
  @ApiOperation({
    description:
      'Danh sách thuốc/đơn vị đã ghi của run, mới ghi trước. Lọc `action`, tìm theo mã/tên/số đăng ký. Trả `counts` theo từng kết quả. Mỗi dòng kèm `changes` `{ [cột]: { from, to, conflict? } }` cho UPDATED/PROMOTED của đợt mới: `from` = giá trị trong máy trước khi áp, `to` = giá trị NGUỒN (chuỗi đầy đủ), `conflict: true` = máy giữ giá trị nhập tay nên `to` chưa được áp; cột from = to bị bỏ. Đợt cũ hoặc dòng không đổi là `null`.',
  })
  items(@Param('id', new ParseUUIDPipe()) id: string, @Query() query: DrugSyncRunItemsQuery) {
    return this.runs.items(id, query);
  }

  @RequirePermissions('drug:conflict:read')
  @Get('runs/:id/warnings')
  @ApiOperation({
    description:
      'Toàn bộ cảnh báo của run, theo thứ tự phát sinh, phân trang `page`/`limit`, tìm theo nội dung bằng `search`. ' +
      'Đợt cũ đã được backfill từ cột cũ (tối đa 200 dòng đầu; số còn lại nằm ở `warningCount` của run).',
  })
  @ApiOkResponse({ type: DrugSyncRunWarningsResponse })
  warnings(@Param('id', new ParseUUIDPipe()) id: string, @Query() query: DrugSyncRunWarningsQuery) {
    return this.runs.warnings(id, query);
  }

  @RequirePermissions('drug:sync')
  @Post('runs/:id/pause')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Tạm dừng đợt thuốc đang chạy (không áp cho UNITS); worker dừng ở lần kiểm kế tiếp, giữ dữ liệu đã tải. Sai trạng thái: 1624.',
  })
  pause(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.runs.pause(id);
  }

  @RequirePermissions('drug:sync')
  @Post('runs/:id/resume')
  @HttpCode(200)
  @ApiOperation({ description: 'Tiếp tục đợt đang tạm dừng, chạy tiếp từ chỗ đã dừng. Sai trạng thái: 1624.' })
  resume(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.runs.resume(id);
  }

  @RequirePermissions('drug:sync')
  @Post('runs/:id/cancel')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Dừng hẳn run chưa kết thúc (kể cả tạm dừng); các lô đã ghi giữ nguyên. Run đã kết thúc trả nguyên trạng.',
  })
  cancel(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.runs.cancel(id);
  }
}
