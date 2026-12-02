import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import {
  CreateHealthRecordRequest,
  HealthRecordAccessQuery,
  InvalidateHealthRecordRequest,
} from './dtos/health-record.request';
import { HealthRecordService } from './health-record.service';

@ApiTags('Health record')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({ status: 400, description: 'RECORD_NOT_FOUND (1600): khách/bản không có; HEALTH_CONSENT_REQUIRED (1902)' })
@ApiResponse({ status: 403, description: 'Khách chưa có ở chi nhánh và không gửi đúng trọn SĐT (lookupPhone)' })
@UseGuards(AuthzGuard, PermissionGuard)
@Controller()
export class HealthRecordController {
  constructor(private readonly service: HealthRecordService) {}

  @RequirePermissions('health-record:read')
  @Get('customer/:id/health-record')
  @ApiOperation({
    description:
      'Mọi bản bệnh sử của khách (kể cả bản đã đánh dấu không còn đúng), mới nhất trước, kèm chi nhánh khai. Mỗi lần mở ghi audit HEALTH_RECORD.VIEWED.',
  })
  list(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: HealthRecordAccessQuery,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.service.list(id, query.lookupPhone, actor);
  }

  @RequirePermissions('health-record:read')
  @Get('customer/:id/for-whom-labels')
  @ApiOperation({ description: 'Nhãn "Mua cho" khách đã dùng, theo lần dùng gần nhất; "Bản thân" luôn đứng đầu.' })
  labels(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: HealthRecordAccessQuery,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.service.forWhomLabels(id, query.lookupPhone, actor);
  }

  @RequirePermissions('health-record:create')
  @Post('customer/:id/health-record')
  @ApiOperation({
    description:
      'Khai bệnh sử mới (bảng chỉ thêm). Khách chưa đồng ý lưu thông tin sức khỏe thì phải gửi consent=true, không thì 400 HEALTH_CONSENT_REQUIRED.',
  })
  create(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateHealthRecordRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.service.createForCustomer(id, dto, actor);
  }

  @RequirePermissions('health-record:invalidate')
  @Post('health-record/:id/invalidate')
  @ApiOperation({ description: 'Đánh dấu bản "không còn đúng" kèm lý do. Đã đánh dấu rồi trả 409 (1903).' })
  invalidate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: InvalidateHealthRecordRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.service.invalidate(id, dto.reason, actor);
  }
}
