import { Body, Controller, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { DrugLeafletDraftDetail } from './dtos/drug-leaflet-draft.response';
import { AttachAndUpdateLeafletRequest, AttachLeafletRequest, LeafletAttachResponse } from './dtos/leaflet-attach.request';
import { ApproveLeafletRequest, LeafletTextEvaluationResponse, SaveLeafletTextRequest } from './dtos/leaflet-review.request';
import { LeafletAttachService } from './leaflet-attach.service';
import { LeafletReviewService } from './leaflet-review.service';

/** Đối chiếu, duyệt bản text của tờ HDSD và gắn bản duyệt vào thuốc đã có. */
@Controller('drug-leaflet-draft')
@ApiTags('Drug leaflet draft')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({
  status: 400,
  description:
    'Mã lỗi: RECORD_NOT_FOUND (1600), DRUG_LEAFLET_DRAFT_CLOSED (1614), DRUG_LEAFLET_DRAFT_NOT_READY (1615), ' +
    'DRUG_LEAFLET_REVISION_CONFLICT (1632)',
})
@UseGuards(AuthzGuard, PermissionGuard)
export class LeafletReviewController {
  constructor(
    private readonly reviewService: LeafletReviewService,
    private readonly attachService: LeafletAttachService,
  ) {}

  @RequirePermissions('product:create')
  @Post(':id/attach')
  @ApiOperation({ description: 'Gắn bản đã duyệt vào một thuốc thành version; không sửa thông tin thuốc.' })
  @ApiOkResponse({ type: LeafletAttachResponse })
  attach(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AttachLeafletRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.attachService.attach(id, dto, actor);
  }

  /** Cần cả hai quyền: tạo version và sửa thông tin thuốc đã có. */
  @RequirePermissions('product:create', 'product:update')
  @Post(':id/attach-and-update')
  @ApiOperation({ description: 'Ghi thông tin vào thuốc MANUAL rồi gắn version; thuốc DQG thì chỉ gắn.' })
  @ApiOkResponse({ type: LeafletAttachResponse })
  attachAndUpdate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AttachAndUpdateLeafletRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.attachService.attachAndUpdate(id, dto, actor);
  }

  @RequirePermissions('product:create')
  @Put(':id/text')
  @ApiOperation({ description: 'Lưu bản đang sửa; trả CER, WER, độ giống và các đoạn khác bản raw.' })
  @ApiOkResponse({ type: LeafletTextEvaluationResponse })
  saveText(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SaveLeafletTextRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.reviewService.saveText(id, dto, actor);
  }

  @RequirePermissions('product:create')
  @Post(':id/approve')
  @ApiOperation({ description: 'Duyệt bản text kèm đánh giá, tạo bản chính thức rồi gửi trích field.' })
  @ApiOkResponse({ type: DrugLeafletDraftDetail })
  approve(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ApproveLeafletRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.reviewService.approve(id, dto, actor);
  }

  @RequirePermissions('product:create')
  @Post(':id/fields/retry')
  @ApiOperation({ description: 'Trích lại field từ bản duyệt mới nhất khi lần trước lỗi.' })
  @ApiOkResponse({ type: DrugLeafletDraftDetail })
  retryFields(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.reviewService.retryFields(id, actor);
  }
}
