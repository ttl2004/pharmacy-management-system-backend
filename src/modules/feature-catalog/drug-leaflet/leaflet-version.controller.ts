import {
  Controller, Get, Param, ParseBoolPipe, ParseIntPipe, ParseUUIDPipe, Post, Query, Req, Res, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { DrugLeafletDraftDetail } from './dtos/drug-leaflet-draft.response';
import { LeafletVersionDetail, LeafletVersionSummary } from './dtos/leaflet-version.response';
import { LeafletTextImportResponse } from './leaflet-text-import-types';
import { LeafletTextImportService } from './leaflet-text-import.service';
import { LeafletVersionService } from './leaflet-version.service';
import { sendLeafletFile } from './send-leaflet-file';

/** Các version tờ HDSD đã duyệt và gắn vào thuốc. */
@Controller('drug-leaflet-version')
@ApiTags('Drug leaflet version')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({ status: 400, description: 'Mã lỗi: RECORD_NOT_FOUND (1600)' })
@UseGuards(AuthzGuard, PermissionGuard)
export class LeafletVersionController {
  constructor(
    private readonly service: LeafletVersionService,
    private readonly textImport: LeafletTextImportService,
  ) {}

  @RequirePermissions('product:create')
  @Post('import-text')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiQuery({ name: 'dryRun', required: false, type: Boolean, description: 'true: chỉ phân tích và khớp thuốc, không ghi' })
  @ApiOperation({
    description:
      'Nhập hàng loạt text HDSD, gắn thẳng vào thuốc (không qua bản nháp, OCR hay trích field). Trường `file`: 1 file CSV ' +
      '(UTF-8, tiêu đề có `Số đăng ký` và `rawText`, tùy chọn `machineText`, `Tên thuốc`) hoặc 1 file ZIP chứa các file `.txt` ' +
      'đặt tên theo số đăng ký. Khớp thuốc theo `registrationNumber` (sau trim, thuốc chưa xóa): không khớp là NOT_FOUND, ' +
      'khớp nhiều thuốc là AMBIGUOUS, đều bị bỏ qua. Text không đổi so với version mới nhất là UNCHANGED. Mỗi dòng khớp tạo ' +
      '1 version mới. Giới hạn: 50 MiB, 1000 dòng, mỗi người 1 lần nhập cùng lúc. Lỗi một dòng không ảnh hưởng dòng khác; ' +
      'vi phạm giới hạn hoặc sai định dạng thì từ chối cả file (DRUG_LEAFLET_IMPORT_REJECTED).',
  })
  @ApiOkResponse({ type: LeafletTextImportResponse })
  importText(
    @Req() request: FastifyRequest,
    @CurrentActor() actor: RequestActor,
    @Query('dryRun', new ParseBoolPipe({ optional: true })) dryRun?: boolean,
  ) {
    return this.textImport.import(request, actor, dryRun ?? false);
  }

  @RequirePermissions('product:read')
  @Get()
  @ApiOperation({ description: 'Version tờ HDSD của một thuốc, mới nhất trước.' })
  @ApiOkResponse({ type: [LeafletVersionSummary] })
  list(@Query('drugId', new ParseUUIDPipe()) drugId: string) {
    return this.service.list(drugId);
  }

  @RequirePermissions('product:read')
  @Get(':id')
  @ApiOperation({ description: 'Chi tiết version: file gốc, raw, bản duyệt, đánh giá.' })
  @ApiOkResponse({ type: LeafletVersionDetail })
  detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.detail(id);
  }

  @RequirePermissions('product:read')
  @Get(':id/files/:index')
  @ApiOperation({ description: 'File gốc của version.' })
  async file(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('index', new ParseIntPipe()) index: number,
    @Res() reply: FastifyReply,
  ) {
    const { name, content } = await this.service.file(id, index);
    await sendLeafletFile(reply, content, name);
  }

  @RequirePermissions('product:create')
  @Post(':id/revise')
  @ApiOperation({ description: 'Mở bản nháp mới từ version này để sửa và duyệt lại.' })
  @ApiOkResponse({ type: DrugLeafletDraftDetail })
  revise(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.service.revise(id, actor);
  }
}
