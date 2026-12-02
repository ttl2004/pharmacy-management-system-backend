import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { HealthRecordAccessQuery } from '../health-record/dtos/health-record.request';
import { HealthSummaryService } from './health-summary.service';

@ApiTags('Health summary')
@ApiBearerAuth(AUTH_JWT)
@UseGuards(AuthzGuard, PermissionGuard)
@Controller()
export class HealthSummaryController {
  constructor(private readonly service: HealthSummaryService) {}

  @RequirePermissions('health-record:read')
  @Get('customer/:id/health-summary')
  @ApiOperation({
    description:
      'Tóm tắt sức khỏe theo đối tượng do AI tạo (cache theo khách). Xem thẻ này tính là mở bệnh sử: ghi audit HEALTH_RECORD.VIEWED (surface AI_SUMMARY). ' +
      'Trả { status: READY, summary, generatedAt } | { status: EMPTY } | { status: UNAVAILABLE, reason: DISABLED | NOT_CONFIGURED | FAILED } (luôn HTTP 200 khi AI lỗi).',
  })
  get(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: HealthRecordAccessQuery,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.service.get(id, actor, query.lookupPhone);
  }
}
