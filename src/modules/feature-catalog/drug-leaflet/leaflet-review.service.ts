import { Injectable } from '@nestjs/common';
import { DrugLeafletDraft, DrugLeafletDraftStatus, DrugLeafletVersion, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { DrugLeafletDraftService } from './drug-leaflet-draft.service';
import type { DrugLeafletDraftDetail } from './dtos/drug-leaflet-draft.response';
import type { ApproveLeafletRequest, LeafletTextEvaluationResponse, SaveLeafletTextRequest } from './dtos/leaflet-review.request';
import { LeafletFieldJobService } from './leaflet-field-job.service';
import { computeTextMetrics, diffSegments, normalizeLeafletText } from './leaflet-text-metrics';
import { DrugLeafletDraftRepository } from './repositories/drug-leaflet-draft.repository';
import { DrugLeafletVersionRepository } from './repositories/drug-leaflet-version.repository';

/** Trạng thái được sửa text và duyệt (duyệt lại được khi chưa lưu thuốc). */
const REVIEWABLE: DrugLeafletDraftStatus[] = ['READY', 'APPROVED'];

/**
 * Job trích field của lần duyệt trước còn dùng được cho `text`: text giống hệt và job đã xong (`fields` là kết quả để
 * chép sang bản duyệt mới) hoặc đang chạy (`fields` trống). Còn lại (text khác, job lỗi, chưa có mã job) trả `null`.
 */
function reusableFieldJob(
  draft: DrugLeafletDraft,
  previous: DrugLeafletVersion | null,
  text: string,
): { fields: Prisma.InputJsonValue | null } | null {
  if (!draft.fieldExtractionId || previous?.approvedText !== text) return null;
  if (draft.fieldStatus === 'PENDING') return { fields: null };
  if (draft.fieldStatus !== 'DONE' || previous.extractedFields === null) return null;
  return { fields: previous.extractedFields as Prisma.InputJsonValue };
}

/** Đối chiếu bản raw, lưu bản đang sửa và duyệt thành bản chính thức. */
@Injectable()
export class LeafletReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly drafts: DrugLeafletDraftRepository,
    private readonly versions: DrugLeafletVersionRepository,
    private readonly fieldJobs: LeafletFieldJobService,
    private readonly draftService: DrugLeafletDraftService,
    private readonly audit: AuditLogService,
  ) {}

  /** Lưu bản đang sửa và trả điểm so chuỗi với bản raw. */
  async saveText(id: string, dto: SaveLeafletTextRequest, actor: RequestActor): Promise<LeafletTextEvaluationResponse> {
    this.assertText(dto.text);
    const result = await this.prisma.drugLeafletDraft.updateMany({
      where: { id, revision: dto.revision, status: { in: REVIEWABLE }, rawText: { not: null } },
      data: { editedText: dto.text, revision: { increment: 1 }, updatedAt: new Date(), updatedBy: actor.user.userId },
    });
    const draft = await this.drafts.findById(id);
    if (!result.count || !draft) {
      this.assertReviewable(draft, dto.revision);
      throw this.conflict();
    }
    const raw = draft.rawText ?? '';
    return { revision: dto.revision + 1, metrics: computeTextMetrics(raw, dto.text), segments: diffSegments(raw, dto.text) };
  }

  /**
   * Một transaction: khoá bản nháp, kiểm `revision`, thêm bản duyệt chưa gắn thuốc, nháp -> APPROVED. Sau commit mới gửi
   * job trích field: lỗi ở đó không làm mất bản duyệt. Duyệt lại text giống hệt lần trước thì dùng lại job / field cũ,
   * không gọi LLM thêm.
   */
  async approve(id: string, dto: ApproveLeafletRequest, actor: RequestActor): Promise<DrugLeafletDraftDetail> {
    this.assertText(dto.text);
    const userId = actor.user.userId;
    const { versionId, reused } = await this.prisma.$transaction(async (tx) => {
      await this.drafts.lockForSave(tx, id);
      const draft = this.assertReviewable(await tx.drugLeafletDraft.findUnique({ where: { id } }), dto.revision);
      const raw = draft.rawText ?? '';
      const reused = reusableFieldJob(draft, await this.versions.findLatestByDraft(id, tx), dto.text);
      const version = await tx.drugLeafletVersion.create({
        data: {
          draftId: id,
          fileKind: draft.fileKind,
          files: draft.files as Prisma.InputJsonValue,
          method: draft.method,
          engine: draft.engine,
          pages: draft.pages ?? Prisma.DbNull,
          machineText: draft.machineText ?? raw,
          rawText: raw,
          approvedText: dto.text,
          textMetrics: computeTextMetrics(raw, dto.text),
          rating: dto.rating,
          errorTags: dto.errorTags ?? [],
          note: dto.note?.trim() || null,
          approvedBy: userId,
          // Job còn đang chạy thì để trống: `completeFields` sẽ ghi vào lần duyệt mới nhất là bản này.
          extractedFields: reused?.fields ?? undefined,
        },
      });
      await tx.drugLeafletDraft.update({
        where: { id },
        data: {
          status: 'APPROVED',
          editedText: dto.text,
          revision: { increment: 1 },
          // Dùng lại thì giữ nguyên trạng thái và mã job: phản hồi gửi OCR lúc lưu thuốc dựa vào mã này.
          ...(!reused && { fieldStatus: 'PENDING' as const, fieldExtractionId: null, fieldError: null }),
          updatedAt: new Date(),
          updatedBy: userId,
        },
      });
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'DRUG_LEAFLET.APPROVED',
          entityType: 'drug_leaflet_versions',
          entityId: version.id,
          entityLabel: 'Tờ HDSD',
          branchIds: [],
          after: { draftId: id, rating: dto.rating, errorTags: dto.errorTags ?? [] },
        },
      ]);
      return { versionId: version.id, reused };
    });
    if (!reused) await this.fieldJobs.submit(id, versionId, dto.text, userId);
    return this.draftService.detail(id);
  }

  /** Gửi lại job trích field khi lỗi, hoặc khi lần gửi trước bị đứt giữa chừng (PENDING mà chưa có job). */
  async retryFields(id: string, actor: RequestActor): Promise<DrugLeafletDraftDetail> {
    const reset = await this.prisma.drugLeafletDraft.updateMany({
      where: { id, status: 'APPROVED', OR: [{ fieldStatus: 'FAILED' }, { fieldStatus: 'PENDING', fieldExtractionId: null }] },
      data: { fieldStatus: 'PENDING', fieldExtractionId: null, fieldError: null, updatedAt: new Date(), updatedBy: actor.user.userId },
    });
    const latest = reset.count ? await this.versions.findLatestByDraft(id) : null;
    if (!latest) {
      throw new ErrorException({
        code: ErrorCode.DRUG_LEAFLET_DRAFT_NOT_READY,
        message: 'Chỉ trích lại được khi lần trích field trước bị lỗi',
      });
    }
    await this.fieldJobs.submit(id, latest.id, latest.approvedText, actor.user.userId);
    return this.draftService.detail(id);
  }

  private assertText(text: string): void {
    if (normalizeLeafletText(text)) return;
    throw new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message: 'Nội dung tờ HDSD đang trống' });
  }

  private assertReviewable(draft: DrugLeafletDraft | null, revision: number): DrugLeafletDraft {
    if (!draft) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Bản nháp không tồn tại' });
    if (draft.status === 'SAVED' || draft.status === 'DISCARDED') {
      throw new ErrorException({ code: ErrorCode.DRUG_LEAFLET_DRAFT_CLOSED, message: 'Bản nháp đã được lưu hoặc đã bỏ' });
    }
    if (!REVIEWABLE.includes(draft.status) || draft.rawText === null) {
      throw new ErrorException({ code: ErrorCode.DRUG_LEAFLET_DRAFT_NOT_READY, message: 'Bản nháp chưa đọc xong, chưa đối chiếu được' });
    }
    if (draft.revision !== revision) throw this.conflict();
    return draft;
  }

  private conflict(): ErrorException {
    return new ErrorException({
      code: ErrorCode.DRUG_LEAFLET_REVISION_CONFLICT,
      message: 'Bản nháp vừa được người khác sửa, hãy tải lại',
    });
  }
}
