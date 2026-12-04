import { Controller, Get, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { DrugLeafletDraftDetail } from './dtos/drug-leaflet-draft.response';
import { LeafletVersionDetail, LeafletVersionSummary } from './dtos/leaflet-version.response';
import { LeafletVersionService } from './leaflet-version.service';
import { sendLeafletFile } from './send-leaflet-file';

/** Các version tờ HDSD đã duyệt và gắn vào thuốc. */
@Controller('drug-leaflet-version')
@ApiTags('Drug leaflet version')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({ status: 400, description: 'Mã lỗi: RECORD_NOT_FOUND (1600)' })
@UseGuards(AuthzGuard, PermissionGuard)
export class LeafletVersionController {
  constructor(private readonly service: LeafletVersionService) {}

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
