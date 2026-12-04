import { Injectable } from '@nestjs/common';
import { DrugLeafletDraft } from '@prisma/client';
import { DrugLeafletDraftDetail, toDraftSummary } from './dtos/drug-leaflet-draft.response';
import { toStoredFiles } from './leaflet-file-store';
import { OcrResult, toLeafletDraftForm } from './ocr-field-mapping';
import { DrugLeafletDraftRepository } from './repositories/drug-leaflet-draft.repository';
import { DrugLeafletVersionRepository } from './repositories/drug-leaflet-version.repository';

/** Dựng chi tiết bản nháp trả cho FE. */
@Injectable()
export class LeafletDraftDetailReader {
  constructor(
    private readonly drafts: DrugLeafletDraftRepository,
    private readonly versions: DrugLeafletVersionRepository,
  ) {}

  async read(draft: DrugLeafletDraft): Promise<DrugLeafletDraftDetail> {
    const [targetDrug, approval] = await Promise.all([
      draft.targetDrugId ? this.drafts.findTargetDrug(draft.targetDrugId) : null,
      this.versions.findLatestByDraft(draft.id),
    ]);
    const userIds = [draft.createdBy, approval?.approvedBy].filter((id): id is string => !!id);
    const names = await this.drafts.userNames([...new Set(userIds)]);
    const form =
      draft.status === 'APPROVED' && draft.fieldStatus === 'DONE' && approval?.extractedFields
        ? toLeafletDraftForm(approval.extractedFields as unknown as OcrResult)
        : null;

    return {
      ...toDraftSummary(draft, names),
      files: toStoredFiles(draft.files).map(({ name, contentType }, index) => ({ index, name, contentType })),
      method: draft.method,
      engine: draft.engine,
      rawText: draft.rawText,
      editedText: draft.editedText,
      revision: draft.revision,
      targetDrug,
      latestApproval: approval && {
        versionId: approval.id,
        approvedAt: approval.approvedAt as unknown as string,
        approvedBy: { id: approval.approvedBy, name: names.get(approval.approvedBy) ?? '' },
        rating: approval.rating,
      },
      fieldStatus: draft.fieldStatus,
      fieldError: draft.fieldError,
      form,
    };
  }
}
