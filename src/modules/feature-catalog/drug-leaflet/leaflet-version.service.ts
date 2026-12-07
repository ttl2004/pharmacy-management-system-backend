import { Injectable } from '@nestjs/common';
import { DrugLeafletVersion, Prisma } from '@prisma/client';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { DrugLeafletDraftService } from './drug-leaflet-draft.service';
import type { DrugLeafletDraftDetail } from './dtos/drug-leaflet-draft.response';
import { LeafletVersionDetail, LeafletVersionSummary, toVersionDetail, toVersionSummary } from './dtos/leaflet-version.response';
import { fileAt, LeafletFileStore, toStoredFiles } from './leaflet-file-store';
import { DrugLeafletDraftRepository } from './repositories/drug-leaflet-draft.repository';
import { DrugLeafletVersionRepository } from './repositories/drug-leaflet-version.repository';

/** Xem các version tờ HDSD của thuốc, và mở lại một version để sửa rồi duyệt thành version mới. */
@Injectable()
export class LeafletVersionService {
  constructor(
    private readonly versions: DrugLeafletVersionRepository,
    private readonly drafts: DrugLeafletDraftRepository,
    private readonly draftService: DrugLeafletDraftService,
    private readonly files: LeafletFileStore,
  ) {}

  async list(drugId: string): Promise<LeafletVersionSummary[]> {
    const rows = await this.versions.listByDrug(drugId);
    const names = await this.drafts.userNames([...new Set(rows.map((row) => row.approvedBy))]);
    return rows.map((row) => toVersionSummary(row, names));
  }

  async detail(id: string): Promise<LeafletVersionDetail> {
    const row = await this.findOrThrow(id);
    const [names, latest] = await Promise.all([
      this.drafts.userNames([row.approvedBy]),
      this.versions.latestNumberOfDrug(row.drugId as string),
    ]);
    return toVersionDetail(row, names, row.version === latest);
  }

  async file(id: string, index: number) {
    const row = await this.findOrThrow(id);
    const file = fileAt(row.files, index);
    return { name: file.name, content: await this.files.read(file) };
  }

  /**
   * Bản nháp mới có thuốc đích, dùng lại file gốc và raw của version; ô sửa bắt đầu từ bản đã duyệt. Chỉ số so chuỗi
   * vẫn so với raw.
   */
  async revise(id: string, actor: RequestActor): Promise<DrugLeafletDraftDetail> {
    const row = await this.findOrThrow(id);
    if (!(await this.drafts.findTargetDrug(row.drugId as string))) {
      throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Thuốc không tồn tại' });
    }
    const draft = await this.drafts.create({
      extractionId: null,
      status: 'READY',
      fileKind: row.fileKind,
      files: row.files as Prisma.InputJsonValue,
      imageCount: row.fileKind === 'IMAGES' ? toStoredFiles(row.files).length : 0,
      // Bản sửa tay từ version nhập hàng loạt là text do người dùng đưa vào, không còn là "nhập hàng loạt".
      method: row.method === 'IMPORTED_TEXT' ? 'PASTED_TEXT' : row.method,
      engine: row.engine,
      pages: row.pages ?? Prisma.DbNull,
      machineText: row.machineText,
      rawText: row.rawText,
      editedText: row.approvedText,
      targetDrugId: row.drugId,
      createdBy: actor.user.userId,
    });
    return this.draftService.detail(draft.id);
  }

  private async findOrThrow(id: string): Promise<DrugLeafletVersion> {
    const row = await this.versions.findAttached(id);
    if (!row) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Version tờ HDSD không tồn tại' });
    return row;
  }
}
