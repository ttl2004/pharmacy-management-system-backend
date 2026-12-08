import { Injectable } from '@nestjs/common';
import { DrugLeafletDraft, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { CreateTextLeafletDraftRequest } from './dtos/create-text-leaflet-draft.request';
import { DrugLeafletDraftDetail, DrugLeafletDraftSummary, toDraftSummary } from './dtos/drug-leaflet-draft.response';
import { LeafletDraftDetailReader } from './leaflet-draft-detail.reader';
import { fileAt, LeafletFileStore, toStoredFiles } from './leaflet-file-store';
import { LeafletOcrSyncService, withoutNul } from './leaflet-ocr-sync.service';
import { normalizeLeafletText } from './leaflet-text-metrics';
import { OcrInvalidStateError, OcrServiceClient } from './ocr-service.client';
import { OcrUsageService } from './ocr-usage.service';
import type { LeafletUpload } from './read-leaflet-upload-parts';
import { DrugLeafletDraftRepository, OPEN_DRAFT_STATUSES } from './repositories/drug-leaflet-draft.repository';

/** Timeout hỏi OCR khi làm mới trạng thái ở danh sách: ngắn để OCR chậm/tắt không treo request. */
const LIST_REFRESH_TIMEOUT_MS = 3_000;
const DETAIL_REFRESH_TIMEOUT_MS = 5_000;

@Injectable()
export class DrugLeafletDraftService {
  constructor(
    private readonly repository: DrugLeafletDraftRepository,
    private readonly ocr: OcrServiceClient,
    private readonly files: LeafletFileStore,
    private readonly sync: LeafletOcrSyncService,
    private readonly reader: LeafletDraftDetailReader,
    private readonly usage: OcrUsageService,
  ) {}

  /**
   * Gửi file sang OCR, giữ file gốc và tạo bản nháp PROCESSING. OCR từ chối file thì báo lỗi, không lưu gì;
   * OCR không gọi được thì vẫn giữ file và tạo bản nháp FAILED để thử lại.
   * `sourceName`: tên nguồn khi nhập hàng loạt (đường dẫn thư mục/file).
   */
  async create(
    upload: LeafletUpload,
    actor: RequestActor,
    targetDrugId?: string,
    sourceName?: string,
  ): Promise<DrugLeafletDraftSummary> {
    if (targetDrugId && !(await this.repository.findTargetDrug(targetDrugId))) {
      throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Thuốc không tồn tại' });
    }
    const id = randomUUID();
    let extractionId: string | null = null;
    let error: string | null = null;
    try {
      ({ id: extractionId } = await this.ocr.createTextExtraction(upload.files, upload.kind));
    } catch (failure) {
      if (!(failure instanceof ErrorException) || failure.errorCode !== ErrorCode.OCR_SERVICE_UNAVAILABLE) throw failure;
      error = 'Chưa gửi được file sang dịch vụ đọc, hãy thử lại';
    }
    const draft = await this.repository.create({
      id,
      extractionId,
      status: extractionId ? 'PROCESSING' : 'FAILED',
      error,
      fileKind: upload.kind,
      files: await this.files.save(id, upload.files),
      imageCount: upload.kind === 'IMAGES' ? upload.files.length : 0,
      targetDrugId: targetDrugId ?? null,
      sourceName: sourceName ?? null,
      createdBy: actor.user.userId,
    });
    if (extractionId) {
      await this.usage.recordPending({
        extractionId,
        draftId: draft.id,
        userId: actor.user.userId,
        kind: 'OCR',
      });
    }
    return this.summaryOf(draft);
  }

  /**
   * Bản nháp từ text có sẵn: không file, không OCR, vào thẳng READY với `rawText` là text đã dán (chỉ bỏ ký tự NUL) để
   * đi tiếp luồng sửa và duyệt như bản nháp OCR.
   */
  async createFromText(dto: CreateTextLeafletDraftRequest, actor: RequestActor): Promise<DrugLeafletDraftSummary> {
    const text = withoutNul(dto.text);
    if (!normalizeLeafletText(text)) {
      throw new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message: 'Nội dung tờ HDSD đang trống' });
    }
    if (dto.targetDrugId && !(await this.repository.findTargetDrug(dto.targetDrugId))) {
      throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Thuốc không tồn tại' });
    }
    const draft = await this.repository.create({
      extractionId: null,
      status: 'READY',
      fileKind: 'TEXT',
      files: [],
      imageCount: 0,
      method: 'PASTED_TEXT',
      machineText: text,
      rawText: text,
      targetDrugId: dto.targetDrugId ?? null,
      createdBy: actor.user.userId,
    });
    return this.summaryOf(draft);
  }

  /** Danh sách bản nháp còn mở; bản PROCESSING được hỏi lại OCR song song, lỗi OCR giữ trạng thái cũ. */
  async list(): Promise<DrugLeafletDraftSummary[]> {
    const drafts = await this.repository.listOpen();
    const refreshed = await Promise.all(drafts.map((draft) => this.sync.refreshQuietly(draft, LIST_REFRESH_TIMEOUT_MS)));
    // Sau làm mới có thể đã sang SAVED/DISCARDED (race hiếm): chỉ trả bản còn mở.
    const open = refreshed.filter((draft) => OPEN_DRAFT_STATUSES.includes(draft.status));
    const ids = [...new Set(open.map((draft) => draft.createdBy).filter((id): id is string => !!id))];
    const names = await this.repository.userNames(ids);
    return open.map((draft) => toDraftSummary(draft, names));
  }

  async detail(id: string): Promise<DrugLeafletDraftDetail> {
    let draft = this.assertOpen(await this.findOrThrow(id));
    draft = await this.sync.refreshQuietly(draft, DETAIL_REFRESH_TIMEOUT_MS);
    draft = await this.sync.backfillLegacy(draft, DETAIL_REFRESH_TIMEOUT_MS);
    return this.reader.read(this.assertOpen(draft));
  }

  /** File gốc của bản nháp còn mở. */
  async file(id: string, index: number) {
    const draft = this.assertOpen(await this.findOrThrow(id));
    const file = fileAt(draft.files, index);
    return { name: file.name, content: await this.files.read(file) };
  }

  /** Gửi lại file gốc cho bản nháp FAILED thành job mới. */
  async retry(id: string, actor: RequestActor): Promise<DrugLeafletDraftSummary> {
    const draft = this.assertOpen(await this.findOrThrow(id));
    if (draft.status !== 'FAILED') {
      throw new ErrorException({ code: ErrorCode.DRUG_LEAFLET_DRAFT_NOT_READY, message: 'Chỉ thử lại được bản nháp bị lỗi' });
    }
    const extractionId = await this.resubmit(draft);
    const updated = await this.repository.updateIfStatus(id, ['FAILED'], {
      extractionId,
      status: 'PROCESSING',
      error: null,
      pages: Prisma.DbNull,
      updatedBy: actor.user.userId,
    });
    if (updated) {
      await this.usage.recordPending({
        extractionId,
        draftId: id,
        userId: actor.user.userId,
        kind: 'OCR',
      });
    }
    return this.summaryOf(this.assertOpen(updated ?? (await this.findOrThrow(id))));
  }

  /** Bỏ bản nháp (không xoá bên OCR, bản đã duyệt vẫn giữ). */
  async discard(id: string, actor: RequestActor): Promise<DrugLeafletDraftSummary> {
    this.assertOpen(await this.findOrThrow(id));
    const updated = await this.repository.updateIfStatus(id, OPEN_DRAFT_STATUSES, {
      status: 'DISCARDED',
      discardedAt: new Date(),
      discardedBy: actor.user.userId,
      updatedBy: actor.user.userId,
    });
    // Không khớp điều kiện = request khác vừa lưu/bỏ trước.
    if (!updated) throw this.closedError();
    return this.summaryOf(updated);
  }

  private async resubmit(draft: DrugLeafletDraft): Promise<string> {
    const stored = toStoredFiles(draft.files);
    if (stored.length) {
      const uploads = await Promise.all(stored.map((file) => this.files.readUpload(file)));
      return (await this.ocr.createTextExtraction(uploads, draft.fileKind)).id;
    }
    // Bản nháp cũ chưa giữ file: nhờ OCR chạy lại job cũ.
    try {
      return (await this.ocr.rerun(draft.extractionId ?? '')).id;
    } catch (error) {
      if (!(error instanceof OcrInvalidStateError)) throw error;
      throw new ErrorException({
        code: ErrorCode.DRUG_LEAFLET_DRAFT_NOT_READY,
        message: 'Bản nháp đã được chạy lại hoặc chưa thể chạy lại, hãy tải lại danh sách',
      });
    }
  }

  private async summaryOf(draft: DrugLeafletDraft): Promise<DrugLeafletDraftSummary> {
    return toDraftSummary(draft, await this.repository.userNames(draft.createdBy ? [draft.createdBy] : []));
  }

  private async findOrThrow(id: string): Promise<DrugLeafletDraft> {
    const draft = await this.repository.findById(id);
    if (!draft) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Bản nháp không tồn tại' });
    return draft;
  }

  private assertOpen(draft: DrugLeafletDraft): DrugLeafletDraft {
    if (draft.status === 'SAVED' || draft.status === 'DISCARDED') throw this.closedError();
    return draft;
  }

  private closedError(): ErrorException {
    return new ErrorException({ code: ErrorCode.DRUG_LEAFLET_DRAFT_CLOSED, message: 'Bản nháp đã được lưu hoặc đã bỏ' });
  }
}
