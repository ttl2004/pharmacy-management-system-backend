import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { ManualDrugInput } from '../drug-leaflet/dtos/manual-drug.request';
import { DrugService } from './drug.service';
import { CreateManualDrugRequest } from './dtos/create-manual-drug.request';
import { DrugQuery, DrugSyncQuery } from './dtos/drug.query';
import { ManualDrugCatalogService } from './manual-drug-catalog.service';

/**
 * Danh mục thuốc dùng chung toàn chuỗi - danh sách thuốc nhà thuốc được phép bán. Thuốc `DQG` chỉ vào bằng đồng bộ từ
 * nguồn CSDL Dược; thuốc `MANUAL` (tự thêm) tạo / sửa / xoá ở đây, có thể điền từ bản nháp ảnh tờ HDSD.
 */
@Controller('drug')
@ApiTags('Drug')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({
  status: 400,
  description:
    'Mã lỗi: RECORD_NOT_FOUND (1600), DRUG_SOURCE_UNAVAILABLE (1607), DRUG_SYNC_IN_PROGRESS (1608), ' +
    'DRUG_SYNC_SUSPICIOUS (1609), DRUG_LEAFLET_DRAFT_CLOSED (1614), DRUG_LEAFLET_DRAFT_NOT_READY (1615), ' +
    'DRUG_REGISTRATION_DUPLICATE_DQG (1616, `details.drugs`), DRUG_REGISTRATION_DUPLICATE_MANUAL (1617, `details.drug`), ' +
    'DRUG_NOT_MANUAL (1618), DRUG_IN_USE (1619, `details.productCount`)',
})
@UseGuards(AuthzGuard, PermissionGuard)
export class DrugController {
  constructor(
    private readonly drugService: DrugService,
    private readonly manualDrugs: ManualDrugCatalogService,
  ) {}

  @RequirePermissions('drug:read')
  @Get()
  @ApiOperation({
    description:
      'Danh sách thuốc (cả DQG và MANUAL, mỗi dòng có `source`), tìm theo mã định danh/tên/thành phần/số đăng ký, ' +
      'lọc theo `source`. Mặc định sắp theo tên.',
  })
  list(@Query() query: DrugQuery) {
    return this.drugService.list(query);
  }

  @RequirePermissions('drug:read')
  @Get(':id')
  @ApiOperation({ description: 'Chi tiết thuốc.' })
  detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.drugService.getDetail(id);
  }

  @RequirePermissions('product:create')
  @Post()
  @ApiOperation({
    description:
      'Thêm thuốc MANUAL vào danh mục (không tạo hàng hoá). Có `leafletDraftId` (+ `rating`) thì bản nháp ảnh tờ HDSD ' +
      'chuyển SAVED trong cùng transaction. Trùng số đăng ký thuốc DQG: 1616 (từ chối); trùng thuốc MANUAL: 1617, gửi ' +
      'lại với `resolution` OVERWRITE_MANUAL để ghi đè. Trả chi tiết thuốc.',
  })
  create(@Body() dto: CreateManualDrugRequest, @CurrentActor() actor: RequestActor) {
    return this.manualDrugs.create(dto, actor);
  }

  @RequirePermissions('product:update')
  @Patch(':id')
  @ApiOperation({
    description:
      'Sửa thuốc MANUAL (DQG trả 1618). Gửi `null`/chuỗi rỗng để xoá trường tuỳ chọn. Đổi số đăng ký trùng thuốc khác ' +
      'trả 1616/1617. Cờ kê đơn/kiểm soát của hàng hoá gắn thuốc được đồng bộ theo thuốc.',
  })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ManualDrugInput,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.manualDrugs.update(id, dto, actor);
  }

  @RequirePermissions('product:update')
  @Delete(':id')
  @ApiOperation({ description: 'Xoá mềm thuốc MANUAL (DQG trả 1618). Còn hàng hoá dùng thuốc thì trả 1619.' })
  remove(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.manualDrugs.remove(id, actor);
  }

  @RequirePermissions('drug:sync')
  @Post('sync')
  @ApiOperation({
    description:
      'Đồng bộ toàn bộ danh mục từ nguồn CSDL Dược: thêm/cập nhật theo mã, thuốc DQG không còn trong nguồn chuyển INACTIVE ' +
      '(thuốc MANUAL không bị đụng tới), ' +
      'cờ kê đơn của hàng hoá đã liên kết cập nhật theo danh mục. Chỉ một lần đồng bộ chạy tại một thời điểm (1608). ' +
      'Chuyển INACTIVE quá 10% thuốc đang hoạt động thì từ chối (1609) trừ khi `force=true`.',
  })
  sync(@Query() query: DrugSyncQuery, @CurrentActor() actor: RequestActor) {
    return this.drugService.sync(actor, query.force ?? false);
  }
}
