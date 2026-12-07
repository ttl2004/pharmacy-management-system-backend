import { Injectable, Logger } from '@nestjs/common';
import { Drug, DrugLeafletDraft, DrugSource, Prisma } from '@prisma/client';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { CorpusExportTrigger } from '../../feature-assistant/corpus/corpus-export-trigger.service';
import { CatalogTransactions } from '../catalog-transactions';
import { DrugLeafletFollowUpService } from './drug-leaflet-follow-up.service';
import type { AttachAndUpdateLeafletRequest, AttachLeafletRequest, LeafletAttachResponse } from './dtos/leaflet-attach.request';
import { compareLeafletFields, toFeedbackFields } from './leaflet-field-diff';
import { ManualDrugWriter, toLeafletFields } from './manual-drug.writer';
import { LeafletDrugFields, OcrResult, toFinalFields, toLeafletDraftForm } from './ocr-field-mapping';
import { RegistrationDuplicateChecker } from './registration-duplicate.checker';
import { DrugLeafletDraftRepository } from './repositories/drug-leaflet-draft.repository';

const MINOR_THRESHOLD_KEY = 'ocr.feedback.minor_edit_threshold';
const DEFAULT_MINOR_THRESHOLD = 0.9;

type AttachInput = {
  draftId: string;
  drugId: string;
  final: LeafletDrugFields;
  actor: RequestActor;
  /** Giá trị của thuốc đích trước khi lưu (không có với thuốc mới tạo). */
  previous?: LeafletDrugFields;
};

/** Gắn bản duyệt của tờ HDSD vào thuốc, cấp số version và chốt độ lệch field. */
@Injectable()
export class LeafletAttachService {
  private readonly logger = new Logger(LeafletAttachService.name);

  constructor(
    private readonly transactions: CatalogTransactions,
    private readonly drafts: DrugLeafletDraftRepository,
    private readonly drugWriter: ManualDrugWriter,
    private readonly duplicates: RegistrationDuplicateChecker,
    private readonly followUp: DrugLeafletFollowUpService,
    private readonly audit: AuditLogService,
    // `?` chỉ để test dựng service bằng tay; trong app Nest vẫn bắt buộc có provider.
    private readonly corpusTrigger?: CorpusExportTrigger,
  ) {}

  /** Chỉ gắn, không ghi vào thông tin thuốc (thuốc DQG, hoặc người không có quyền sửa thuốc). */
  async attach(draftId: string, dto: AttachLeafletRequest, actor: RequestActor): Promise<LeafletAttachResponse> {
    await this.transactions.write([], async (tx) => {
      await this.assertAttachable(tx, draftId);
      const previous = toLeafletFields((await this.findDrug(tx, dto.drugId)) as Partial<LeafletDrugFields>);
      const final = toLeafletFields(dto.fields);
      await this.attachInTx(tx, { draftId, drugId: dto.drugId, final, actor, previous });
    });
    this.runFollowUp(draftId);
    return { drugId: dto.drugId, drugUpdated: false };
  }

  /** Thuốc MANUAL: ghi thông tin rồi gắn trong cùng transaction. Thuốc DQG (kể cả vừa được đồng bộ nâng cấp): chỉ gắn. */
  async attachAndUpdate(
    draftId: string,
    dto: AttachAndUpdateLeafletRequest,
    actor: RequestActor,
  ): Promise<LeafletAttachResponse> {
    const drugUpdated = await this.transactions.write([], async (tx) => {
      await this.assertAttachable(tx, draftId);
      const drug = await this.findDrug(tx, dto.drugId);
      const manual = drug.source === DrugSource.MANUAL;
      if (manual) {
        await this.duplicates.lock(tx, dto.drug.registrationNumber);
        this.duplicates.decide(await this.duplicates.find(tx, dto.drug.registrationNumber, drug.id));
        await this.drugWriter.update(tx, drug.id, dto.drug, actor);
      }
      await this.attachInTx(tx, {
        draftId,
        drugId: drug.id,
        final: toLeafletFields(dto.drug),
        actor,
        previous: toLeafletFields(drug as Partial<LeafletDrugFields>),
      });
      return manual;
    });
    this.runFollowUp(draftId);
    return { drugId: dto.drugId, drugUpdated };
  }

  /** Khoá dòng bản nháp trước mọi việc ghi: lần lưu thứ hai chờ ở đây rồi thấy SAVED (1614). */
  async assertAttachable(tx: Prisma.TransactionClient, draftId: string): Promise<void> {
    const draft = await this.drafts.lockForSave(tx, draftId);
    if (!draft) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Bản nháp không tồn tại' });
    if (draft.status === 'SAVED' || draft.status === 'DISCARDED') {
      throw new ErrorException({ code: ErrorCode.DRUG_LEAFLET_DRAFT_CLOSED, message: 'Bản nháp đã được lưu hoặc đã bỏ' });
    }
    if (draft.status !== 'APPROVED') {
      throw new ErrorException({ code: ErrorCode.DRUG_LEAFLET_DRAFT_NOT_READY, message: 'Tờ HDSD chưa được duyệt, chưa lưu được' });
    }
  }

  /**
   * Gọi sau `assertAttachable` trong cùng transaction. Mọi bản duyệt chưa gắn của bản nháp thành version tiếp theo của
   * thuốc theo thứ tự duyệt; field chốt và độ lệch ghi ở bản mới nhất; nháp -> SAVED.
   */
  async attachInTx(tx: Prisma.TransactionClient, { draftId, drugId, final, actor, previous }: AttachInput): Promise<void> {
    // Cùng khoá với writer: hai bản nháp gắn cùng thuốc chạy nối tiếp nên không trùng số version.
    await lockAdvisoryKeys(tx, [`drug:${drugId}`]);
    const drug = await this.findDrug(tx, drugId);
    const draft = await tx.drugLeafletDraft.findUniqueOrThrow({ where: { id: draftId } });
    const pending = await tx.drugLeafletVersion.findMany({
      where: { draftId, drugId: null },
      orderBy: [{ approvedAt: 'asc' }, { id: 'asc' }],
    });
    const latest = pending.at(-1);
    if (!latest) {
      throw new ErrorException({ code: ErrorCode.DRUG_LEAFLET_DRAFT_NOT_READY, message: 'Bản nháp không còn bản duyệt chưa gắn' });
    }
    const { _max } = await tx.drugLeafletVersion.aggregate({ where: { drugId }, _max: { version: true } });
    const first = (_max.version ?? 0) + 1;
    const callerId = actor.user.userId;
    const now = new Date();

    const extracted =
      draft.fieldStatus === 'DONE' && latest.extractedFields
        ? toLeafletDraftForm(latest.extractedFields as unknown as OcrResult).raw
        : null;
    const finalFields = toFinalFields(final);
    const existing = previous && toFinalFields(previous);
    const fieldDiff = extracted
      ? compareLeafletFields(extracted, finalFields, await this.minorThreshold(tx), existing)
      : null;

    for (const [index, version] of pending.entries()) {
      await tx.drugLeafletVersion.update({
        where: { id: version.id },
        data: {
          drugId,
          version: first + index,
          attachedBy: callerId,
          attachedAt: now,
          ...(version.id === latest.id && { finalFields, fieldDiff: fieldDiff ?? Prisma.DbNull }),
        },
      });
    }
    await this.drafts.markSaved(tx, draftId, {
      drugId,
      productId: null,
      savedAt: now,
      savedBy: callerId,
      updatedBy: callerId,
      ...this.feedbackOf(draft, latest.rating, extracted ? toFeedbackFields(extracted, finalFields, existing) : null, now),
    });
    await this.audit.record(tx, auditActorOf(actor), [
      {
        event: 'DRUG_LEAFLET.ATTACHED',
        entityType: 'drugs',
        entityId: drugId,
        entityLabel: drug.code,
        branchIds: [],
        after: { draftId, versions: pending.map((_, index) => first + index) },
      },
    ]);
  }

  /** Sau commit: gửi feedback chạy nền (lỗi chỉ ghi log, cron 15 phút thử lại) và yêu cầu cập nhật corpus chatbot. */
  runFollowUp(draftId: string): void {
    this.corpusTrigger?.request('leaflet-attach');
    void this.followUp.run(draftId).catch((error: unknown) => {
      this.logger.warn(`Việc sau lưu bản nháp ${draftId} lỗi, cron sẽ thử lại: ${String(error)}`);
    });
  }

  /** Chỉ có feedback theo field khi máy trích được; không có thì coi như đã gửi để cron không thử. */
  private feedbackOf(draft: DrugLeafletDraft, rating: number | null, finalFields: Record<string, string> | null, now: Date) {
    return finalFields && draft.fieldExtractionId
      ? { feedbackPayload: { rating, final_fields: finalFields } }
      : { feedbackPayload: Prisma.DbNull, feedbackSentAt: now };
  }

  private async findDrug(tx: Prisma.TransactionClient, id: string): Promise<Drug> {
    const drug = await tx.drug.findFirst({ where: { id, isDeleted: false } });
    if (!drug) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Thuốc không tồn tại' });
    return drug;
  }

  private async minorThreshold(tx: Prisma.TransactionClient): Promise<number> {
    const row = await tx.systemSetting.findUnique({ where: { key: MINOR_THRESHOLD_KEY }, select: { value: true } });
    return typeof row?.value === 'number' ? row.value : DEFAULT_MINOR_THRESHOLD;
  }
}
