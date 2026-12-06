import { Body, Controller, Get, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { OcrUploadLimitsResponse } from '../../feature-system-setting/dtos/ocr-settings.response';
import { OcrSettingsService } from '../../feature-system-setting/ocr-settings.service';
import { DrugLeafletDraftService } from './drug-leaflet-draft.service';
import { CreateTextLeafletDraftRequest } from './dtos/create-text-leaflet-draft.request';
import { DrugLeafletDraftDetail } from './dtos/drug-leaflet-draft.response';
import { LeafletImportResponse, LeafletImportService } from './leaflet-import.service';
import { readLeafletUploadParts } from './read-leaflet-upload-parts';
import { sendLeafletFile } from './send-leaflet-file';

/**
 * Bản nháp tờ HDSD: tải ảnh/PDF/DOCX, xem file gốc và bản raw. Đối chiếu và duyệt ở `LeafletReviewController`; lưu thành
 * thuốc đi qua `POST /drug` kèm `leafletDraftId`.
 */
@Controller('drug-leaflet-draft')
@ApiTags('Drug leaflet draft')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({
  status: 400,
  description:
    'Mã lỗi: RECORD_NOT_FOUND (1600), OCR_SERVICE_UNAVAILABLE (1612), DRUG_LEAFLET_IMAGE_REJECTED (1613), ' +
    'DRUG_LEAFLET_DRAFT_CLOSED (1614), DRUG_LEAFLET_IMPORT_REJECTED (1633)',
})
@UseGuards(AuthzGuard, PermissionGuard)
export class DrugLeafletController {
  constructor(
    private readonly draftService: DrugLeafletDraftService,
    private readonly ocrSettings: OcrSettingsService,
    private readonly importService: LeafletImportService,
  ) {}

  @RequirePermissions('product:create')
  @Get('upload-limits')
  @ApiOperation({ description: 'Giới hạn tải tờ HDSD: số ảnh, dung lượng ảnh và tài liệu (MiB), số trang PDF.' })
  @ApiOkResponse({ type: OcrUploadLimitsResponse })
  uploadLimits() {
    return this.ocrSettings.getUploadLimits();
  }

  @RequirePermissions('product:create')
  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiQuery({ name: 'targetDrugId', required: false, description: 'Tải tờ HDSD cho một thuốc đã có' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['files'],
      properties: { files: { type: 'array', minItems: 1, items: { type: 'string', format: 'binary' } } },
    },
  })
  @ApiOperation({
    description:
      'Tải tờ HDSD qua trường `files`: nhiều ảnh (JPEG/PNG/WebP/HEIC), hoặc 1 PDF, hoặc 1 DOCX. Xem giới hạn ở ' +
      'GET /drug-leaflet-draft/upload-limits. Tạo bản nháp PROCESSING (FAILED nếu chưa gửi được sang OCR).',
  })
  async create(
    @Req() request: FastifyRequest,
    @CurrentActor() actor: RequestActor,
    @Query('targetDrugId', new ParseUUIDPipe({ optional: true })) targetDrugId?: string,
  ) {
    const upload = await readLeafletUploadParts(request, await this.ocrSettings.getUploadLimits());
    return this.draftService.create(upload, actor, targetDrugId);
  }

  @RequirePermissions('product:create')
  @Post('import')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['files'],
      properties: { files: { type: 'array', minItems: 1, items: { type: 'string', format: 'binary' } } },
    },
  })
  @ApiOperation({
    description:
      'Nhập tờ HDSD hàng loạt qua trường `files`: nhiều file ZIP và/hoặc PDF/DOCX trộn lẫn ' +
      'tùy ý (người dùng chọn cộng dồn từ nhiều thư mục), không nhận ảnh lẻ (ảnh phải đóng gói trong ZIP). Thứ tự tạo bản nháp ' +
      'theo thứ tự file trong request. Khi request có hơn 1 file, `source` của mục từ ZIP có tiền tố tên ZIP (ví dụ ' +
      '`ds-anh.zip/Forlax`, ảnh ở gốc ZIP là `ds-anh.zip/(thư mục gốc của ZIP)`); đúng 1 ZIP duy nhất thì không tiền tố. ' +
      'Số part tối đa = `maxImportLeaflets`. Trong mỗi ZIP: mỗi PDF/DOCX là 1 thuốc; ảnh gom ' +
      'theo thư mục chứa trực tiếp, mỗi thư mục là 1 thuốc; bỏ qua thư mục, `__MACOSX/`, file bắt đầu bằng `.`, ' +
      '`Thumbs.db`, `desktop.ini`; file khác loại ghi SKIPPED. Bản nháp tạo lần lượt (nên số thuốc tối đa mỗi lần nhập chỉ 1..50 để không vượt thời gian chờ của proxy), không gắn thuốc, lưu `sourceName`; ' +
      'lỗi một thuốc ghi FAILED, không ảnh hưởng thuốc khác. Giới hạn: `maxImportMb` (tổng mọi file), `maxImportLeaflets` ở ' +
      'GET /drug-leaflet-draft/upload-limits; cố định (tính gộp mọi ZIP): tổng sau giải nén 300 MiB, tối đa 1000 mục, mỗi người ' +
      '1 lần nhập cùng lúc. Vi phạm các điều kiện trên thì từ chối cả lô (DRUG_LEAFLET_IMPORT_REJECTED).',
  })
  @ApiOkResponse({ type: LeafletImportResponse })
  importLeaflets(@Req() request: FastifyRequest, @CurrentActor() actor: RequestActor) {
    return this.importService.import(request, actor);
  }

  @RequirePermissions('product:create')
  @Post('text')
  @ApiOperation({
    description:
      'Tạo bản nháp từ text tờ HDSD có sẵn, không cần file và không qua OCR. Bản nháp vào thẳng READY, ' +
      'đi tiếp luồng sửa, duyệt và gắn thuốc như bản nháp OCR. `targetDrugId`: tải cho một thuốc đã có.',
  })
  createFromText(@Body() dto: CreateTextLeafletDraftRequest, @CurrentActor() actor: RequestActor) {
    return this.draftService.createFromText(dto, actor);
  }

  @RequirePermissions('product:read')
  @Get()
  @ApiOperation({
    description:
      'Bản nháp đang xử lý/chờ duyệt/đã duyệt/lỗi, mới nhất trước. Bản PROCESSING được hỏi lại OCR (timeout 3 giây).',
  })
  list() {
    return this.draftService.list();
  }

  @RequirePermissions('product:read')
  @Get(':id')
  @ApiOperation({ description: 'Chi tiết bản nháp: file gốc, bản raw, bản đang sửa, lần duyệt mới nhất, field đã trích.' })
  @ApiOkResponse({ type: DrugLeafletDraftDetail })
  detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.draftService.detail(id);
  }

  /**
   * Trả byte file thô, không bọc envelope: dùng `@Res()` không passthrough nên Nest bỏ qua giá trị trả về
   * (kể cả kết quả của `TransformInterceptor`) và chính handler gửi reply.
   */
  @RequirePermissions('product:read')
  @Get(':id/files/:index')
  @ApiOperation({ description: 'File gốc của bản nháp.' })
  async file(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('index', new ParseIntPipe()) index: number,
    @Res() reply: FastifyReply,
  ) {
    const { name, content } = await this.draftService.file(id, index);
    await sendLeafletFile(reply, content, name);
  }

  @RequirePermissions('product:create')
  @Post(':id/retry')
  @ApiOperation({ description: 'Gửi lại file gốc cho bản nháp FAILED, về PROCESSING.' })
  retry(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.draftService.retry(id, actor);
  }

  @RequirePermissions('product:create')
  @Post(':id/discard')
  @ApiOperation({ description: 'Bỏ bản nháp (không xoá bản đã duyệt).' })
  discard(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.draftService.discard(id, actor);
  }
}
