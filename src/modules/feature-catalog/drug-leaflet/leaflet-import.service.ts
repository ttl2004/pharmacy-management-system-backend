import { Injectable, Logger } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { OcrSettingsService } from '../../feature-system-setting/ocr-settings.service';
import { DrugLeafletDraftService } from './drug-leaflet-draft.service';
import { leafletImportRejected, type LeafletImportCandidate, type LeafletImportKind } from './leaflet-import-types';
import { readLeafletImportParts } from './read-leaflet-import-parts';
import { createZipBudget, documentCandidate, splitLeafletZip } from './split-leaflet-zip';

export class LeafletImportItemResponse {
  @ApiProperty({
    description:
      'Đường dẫn thư mục/file trong ZIP (có tiền tố `<tên ZIP>/` khi request có hơn 1 file), hoặc tên file PDF/DOCX chọn lẻ',
  })
  source: string;
  @ApiProperty({ enum: ['IMAGES', 'PDF', 'DOCX'], nullable: true }) kind: LeafletImportKind | null;
  @ApiProperty({ description: '0 nếu không phải ảnh' }) imageCount: number;
  @ApiProperty({ enum: ['CREATED', 'FAILED', 'SKIPPED'] }) status: 'CREATED' | 'FAILED' | 'SKIPPED';
  @ApiProperty({ type: String, nullable: true, description: 'Khi CREATED' }) draftId: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Khi FAILED/SKIPPED' }) message: string | null;
}

export class LeafletImportResponse {
  @ApiProperty({ description: 'Số mục trong items' }) total: number;
  @ApiProperty() created: number;
  @ApiProperty() failed: number;
  @ApiProperty() skipped: number;
  @ApiProperty({ type: [LeafletImportItemResponse] }) items: LeafletImportItemResponse[];
}

@Injectable()
export class LeafletImportService {
  /** Người dùng đang có import chạy (trong bộ nhớ, một tiến trình): mỗi người chỉ 1 import cùng lúc. */
  private readonly logger = new Logger(LeafletImportService.name);
  private readonly running = new Set<string>();

  constructor(
    private readonly drafts: DrugLeafletDraftService,
    private readonly ocrSettings: OcrSettingsService,
  ) {}

  /** Đọc các file (nhiều ZIP/PDF/DOCX), tách thành các thuốc rồi tạo bản nháp lần lượt (không song song); lỗi một thuốc không ảnh hưởng thuốc khác. */
  async import(request: FastifyRequest, actor: RequestActor): Promise<LeafletImportResponse> {
    const userId = actor.user.userId;
    if (this.running.has(userId))
      throw leafletImportRejected('Bạn đang có một lần nhập HDSD hàng loạt chưa xong, hãy chờ nó hoàn tất');
    this.running.add(userId);
    try {
      const limits = await this.ocrSettings.getUploadLimits();
      const entries = await readLeafletImportParts(request, limits);
      // Nhiều file thì thêm tiền tố tên ZIP vào source; đúng 1 ZIP duy nhất giữ source như cũ.
      const prefixSource = entries.length > 1;
      const budget = createZipBudget();
      const candidates = entries.flatMap((entry) =>
        entry.type === 'ZIP'
          ? splitLeafletZip(entry.zip, limits, { budget, zipName: entry.filename, prefixSource })
          : [documentCandidate(entry.file.filename, entry.file, entry.kind, limits.maxDocumentMb)],
      );

      const valid = candidates.filter((candidate) => candidate.status === 'READY').length;
      if (valid === 0)
        throw leafletImportRejected('Không có thuốc hợp lệ nào để nhập (cần ảnh trong thư mục, hoặc file PDF, DOCX)');
      if (valid > limits.maxImportLeaflets) {
        throw leafletImportRejected(
          `Có ${valid} thuốc hợp lệ, vượt giới hạn ${limits.maxImportLeaflets} thuốc mỗi lần nhập`,
        );
      }

      const items: LeafletImportItemResponse[] = [];
      for (const candidate of candidates) items.push(await this.createOne(candidate, actor));
      return {
        total: items.length,
        created: items.filter((item) => item.status === 'CREATED').length,
        failed: items.filter((item) => item.status === 'FAILED').length,
        skipped: items.filter((item) => item.status === 'SKIPPED').length,
        items,
      };
    } finally {
      this.running.delete(userId);
    }
  }

  private async createOne(candidate: LeafletImportCandidate, actor: RequestActor): Promise<LeafletImportItemResponse> {
    const { source, kind, imageCount } = candidate;
    if (candidate.status !== 'READY' || !candidate.upload) {
      const status = candidate.status === 'SKIPPED' ? 'SKIPPED' : 'FAILED';
      return { source, kind, imageCount, status, draftId: null, message: candidate.message };
    }
    try {
      const draft = await this.drafts.create(candidate.upload, actor, undefined, source.slice(0, 500));
      return { source, kind, imageCount, status: 'CREATED', draftId: draft.id, message: null };
    } catch (error) {
      if (!(error instanceof ErrorException)) {
        this.logger.error(
          `Nhập HDSD hàng loạt: lỗi tạo bản nháp cho "${source}"`,
          error instanceof Error ? error.stack : String(error),
        );
      }
      const message = error instanceof ErrorException ? error.message : 'Không tạo được bản nháp';
      return { source, kind, imageCount, status: 'FAILED', draftId: null, message };
    }
  }
}
