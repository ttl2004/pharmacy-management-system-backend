import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import {
  AnyAuthenticated,
  RequirePermissions,
} from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import {
  DeleteOrphanNoteQuery,
  InteractionCatalogQuery,
  SaveInteractionNoteRequest,
} from './dtos/interaction-catalog.dto';
import { InteractionCatalogService } from './interaction-catalog.service';

/**
 * Danh mục tương tác thuốc cho màn quản trị: hoạt chất, tương tác hoạt chất–hoạt chất / thức ăn / bệnh (chỉ đọc) và
 * ghi chú của quản trị. Bảng ánh xạ số đăng ký → hoạt chất không có route ở đây.
 */
@Controller('interaction-catalog')
@ApiTags('Interaction catalog')
@ApiBearerAuth(AUTH_JWT)
@UseGuards(AuthzGuard, PermissionGuard)
export class InteractionCatalogController {
  constructor(private readonly catalog: InteractionCatalogService) {}

  @AnyAuthenticated()
  @Get('drugs')
  @ApiOperation({
    description: 'Danh sách hoạt chất DDInter. Tìm theo tên hoặc mã DDInter. Mọi vai trò đã đăng nhập đều xem được.',
  })
  drugs(@Query() query: InteractionCatalogQuery) {
    return this.catalog.listDrugs(query);
  }

  @AnyAuthenticated()
  @Get('pairs')
  @ApiOperation({
    description:
      'Tương tác hoạt chất – hoạt chất (235 nghìn dòng, phân trang). Tìm theo tên một trong hai hoạt chất; lọc `level`.',
  })
  pairs(@Query() query: InteractionCatalogQuery) {
    return this.catalog.listPairs(query);
  }

  @AnyAuthenticated()
  @Get('diseases')
  @ApiOperation({
    description: 'Tương tác hoạt chất – bệnh. Tìm theo tên hoạt chất / bệnh; lọc `level` (Major|Moderate|Minor).',
  })
  diseases(@Query() query: InteractionCatalogQuery) {
    return this.catalog.listDiseases(query);
  }

  @AnyAuthenticated()
  @Get('foods')
  @ApiOperation({
    description: 'Tương tác hoạt chất – thức ăn. Tìm theo tên hoạt chất / thức ăn; lọc `level` (Major|Moderate|Minor).',
  })
  foods(@Query() query: InteractionCatalogQuery) {
    return this.catalog.listFoods(query);
  }

  @RequirePermissions('interaction-note:update')
  @Put('notes')
  @ApiResponse({
    status: 400,
    description:
      'RECORD_NOT_FOUND (1600), INTERACTION_NOTE_CONFLICT (1807: có người vừa sửa, `details.currentVersion`)',
  })
  @ApiOperation({
    description:
      'Lưu ghi chú cho một dòng danh mục (nội dung rỗng = xoá). `expectedVersion` là phiên bản đang xem, 0 nếu chưa có ghi chú.',
  })
  saveNote(@Body() dto: SaveInteractionNoteRequest, @CurrentActor() actor: RequestActor) {
    return this.catalog.saveNote(dto, actor);
  }

  @RequirePermissions('interaction-note:update')
  @Get('orphan-notes')
  @ApiOperation({
    description: 'Ghi chú không còn dòng gốc: dòng nguồn không còn sau khi nạp lại CSV. Chỉ người có quyền sửa ghi chú.',
  })
  orphanNotes(@Query() query: InteractionCatalogQuery) {
    return this.catalog.listOrphanNotes(query);
  }

  @RequirePermissions('interaction-note:update')
  @Delete('orphan-notes/:id')
  @HttpCode(200)
  @ApiResponse({ status: 400, description: 'RECORD_NOT_FOUND (1600), INTERACTION_NOTE_CONFLICT (1807)' })
  @ApiOperation({
    description: 'Xoá một ghi chú không còn dòng gốc; `expectedVersion` là phiên bản đang xem. Ghi chú còn dòng nguồn → 1002.',
  })
  async deleteOrphan(@Param('id', new ParseUUIDPipe()) id: string, @Query() query: DeleteOrphanNoteQuery) {
    await this.catalog.deleteOrphanNote(id, query.expectedVersion);
  }
}
