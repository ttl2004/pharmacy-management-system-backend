import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiProduces, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { OcrUploadLimitsResponse } from '../../feature-system-setting/dtos/ocr-settings.response';
import { OcrSettingsService } from '../../feature-system-setting/ocr-settings.service';
import { DrugLeafletDraftService } from './drug-leaflet-draft.service';
import { readLeafletImageParts } from './read-leaflet-image-parts';

/**
 * Bản nháp thuốc từ ảnh tờ HDSD (design §5.4): tải ảnh, OCR, đọc kết quả để điền form thuốc. Lưu bản nháp đi qua
 * `POST /drug` kèm `leafletDraftId` (tạo thuốc MANUAL, không tạo hàng hoá).
 */
@Controller('drug-leaflet-draft')
@ApiTags('Drug leaflet draft')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({
  status: 400,
  description:
    'Mã lỗi: RECORD_NOT_FOUND (1600), OCR_SERVICE_UNAVAILABLE (1612), DRUG_LEAFLET_IMAGE_REJECTED (1613), ' +
    'DRUG_LEAFLET_DRAFT_CLOSED (1614)',
})
@UseGuards(AuthzGuard, PermissionGuard)
export class DrugLeafletController {
  constructor(
    private readonly draftService: DrugLeafletDraftService,
    private readonly ocrSettings: OcrSettingsService,
  ) {}

  @RequirePermissions('product:create')
  @Get('upload-limits')
  @ApiOperation({ description: 'Giới hạn số ảnh tờ HDSD mỗi lần tải và dung lượng mỗi ảnh (MiB).' })
  @ApiOkResponse({ type: OcrUploadLimitsResponse })
  uploadLimits() {
    return this.ocrSettings.getUploadLimits();
  }

  @RequirePermissions('product:create')
  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['images'],
      properties: { images: { type: 'array', minItems: 1, items: { type: 'string', format: 'binary' } } },
    },
  })
  @ApiOperation({
    description:
      'Tải ảnh tờ HDSD (JPEG/PNG/WebP/HEIC) qua trường `images`. Xem giới hạn hiện tại ở GET /drug-leaflet-draft/upload-limits. ' +
      'Chuyển sang OCR và tạo bản nháp PROCESSING.',
  })
  async create(@Req() request: FastifyRequest, @CurrentActor() actor: RequestActor) {
    const limits = await this.ocrSettings.getUploadLimits();
    const files = await readLeafletImageParts(request, limits);
    return this.draftService.create(files, actor, limits);
  }

  @RequirePermissions('product:read')
  @Get()
  @ApiOperation({
    description:
      'Bản nháp đang xử lý/sẵn sàng/lỗi, mới nhất trước. Bản PROCESSING được hỏi lại OCR (timeout 3 giây, OCR lỗi thì giữ trạng thái cũ).',
  })
  list() {
    return this.draftService.list();
  }

  @RequirePermissions('product:read')
  @Get(':id')
  @ApiOperation({ description: 'Chi tiết bản nháp; khi READY có `form` (đã ánh xạ sang form thuốc) và 16 giá trị gốc `raw`.' })
  detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.draftService.detail(id);
  }

  /**
   * Trả byte ảnh thô, không bọc envelope: dùng `@Res()` không passthrough nên Nest bỏ qua giá trị trả về
   * (kể cả kết quả của `TransformInterceptor`) và chính handler gửi reply.
   */
  @RequirePermissions('product:read')
  @Get(':id/images/:index')
  @ApiProduces('image/webp')
  @ApiOperation({ description: 'Ảnh WebP của bản nháp (proxy từ OCR, FE không cần khoá OCR).' })
  async image(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('index', new ParseIntPipe()) index: number,
    @Res() reply: FastifyReply,
  ) {
    const { buffer, contentType } = await this.draftService.image(id, index);
    await reply
      .header('Content-Type', contentType)
      .header('Cache-Control', 'private, max-age=300')
      .send(buffer);
  }

  @RequirePermissions('product:create')
  @Post(':id/retry')
  @ApiOperation({ description: 'Chạy lại OCR cho bản nháp FAILED, về PROCESSING.' })
  retry(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.draftService.retry(id, actor);
  }

  @RequirePermissions('product:create')
  @Post(':id/discard')
  @ApiOperation({ description: 'Bỏ bản nháp (không xoá bên OCR).' })
  discard(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.draftService.discard(id, actor);
  }

}
