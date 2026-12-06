import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  DosageForm,
  DrugLeafletDraft,
  DrugLeafletDraftStatus,
  DrugSource,
  LeafletExtractionMethod,
  LeafletFieldStatus,
  LeafletFileKind,
} from '@prisma/client';
import { toStoredFiles } from '../leaflet-file-store';
import { normalizeLeafletText } from '../leaflet-text-metrics';
import type { LeafletDrugFields, OcrFieldKey } from '../ocr-field-mapping';

export class DrugLeafletDraftCreatorResponse {
  @ApiProperty() id: string;
  @ApiProperty({ description: 'Rỗng nếu không tìm thấy người dùng' }) name: string;
}

export class LeafletFileResponse {
  @ApiProperty({ description: 'Dùng với GET .../files/:index' }) index: number;
  @ApiProperty() name: string;
  @ApiProperty() contentType: string;
}

export class DrugLeafletDraftSummary {
  @ApiProperty() id: string;
  @ApiProperty({ enum: DrugLeafletDraftStatus }) status: DrugLeafletDraftStatus;
  @ApiProperty({ type: String, nullable: true }) error: string | null;
  @ApiProperty({ enum: LeafletFileKind }) fileKind: LeafletFileKind;
  @ApiProperty({ description: '0 với tài liệu PDF/DOCX' }) imageCount: number;
  @ApiProperty({ type: String, nullable: true, description: 'Tên thư mục/file nguồn khi nhập hàng loạt' }) sourceName: string | null;
  @ApiProperty({ description: 'READY nhưng không đọc được chữ nào (vd DOCX chỉ chứa ảnh)' }) textEmpty: boolean;
  @ApiProperty({ type: [LeafletFileResponse] }) files: LeafletFileResponse[];
  @ApiProperty({ description: 'ISO 8601' }) createdAt: string;
  @ApiProperty({ type: DrugLeafletDraftCreatorResponse }) createdBy: DrugLeafletDraftCreatorResponse;
}

export class LeafletTargetDrugResponse {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) registrationNumber: string | null;
  @ApiProperty({ enum: DrugSource }) source: DrugSource;
}

export class LeafletApprovalResponse {
  @ApiProperty() versionId: string;
  @ApiProperty({ description: 'ISO 8601' }) approvedAt: string;
  @ApiProperty({ type: DrugLeafletDraftCreatorResponse }) approvedBy: DrugLeafletDraftCreatorResponse;
  @ApiProperty({ minimum: 1, maximum: 5 }) rating: number;
}

/** Field đã ánh xạ sang form thuốc kèm 16 giá trị gốc của OCR. */
export class DrugLeafletDraftForm {
  @ApiProperty({ type: 'object', additionalProperties: true }) drug: LeafletDrugFields;
  @ApiProperty({ enum: DosageForm, nullable: true }) dosageForm: DosageForm | null;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } }) raw: Record<OcrFieldKey, string>;
}

export class DrugLeafletDraftDetail extends DrugLeafletDraftSummary {
  @ApiProperty({ enum: LeafletExtractionMethod, nullable: true }) method: LeafletExtractionMethod | null;
  @ApiProperty({ type: String, nullable: true }) engine: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Bản raw của máy, không đổi' }) rawText: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Bản đang sửa' }) editedText: string | null;
  @ApiProperty({ description: 'Gửi kèm khi lưu text hoặc duyệt' }) revision: number;
  @ApiProperty({ type: LeafletTargetDrugResponse, nullable: true }) targetDrug: LeafletTargetDrugResponse | null;
  @ApiProperty({ type: LeafletApprovalResponse, nullable: true }) latestApproval: LeafletApprovalResponse | null;
  @ApiProperty({ enum: LeafletFieldStatus, nullable: true }) fieldStatus: LeafletFieldStatus | null;
  @ApiProperty({ type: String, nullable: true }) fieldError: string | null;
  @ApiPropertyOptional({ type: DrugLeafletDraftForm, nullable: true, description: 'Chỉ khi APPROVED và fieldStatus = DONE' })
  form: DrugLeafletDraftForm | null;
}

/** `createdAt` giữ `Date` (ép kiểu): `TransformInterceptor` đổi sang ISO 8601 khi trả ra. */
export function toDraftSummary(draft: DrugLeafletDraft, names: Map<string, string>): DrugLeafletDraftSummary {
  const creatorId = draft.createdBy ?? '';
  return {
    id: draft.id,
    status: draft.status,
    error: draft.error,
    fileKind: draft.fileKind,
    imageCount: draft.imageCount,
    sourceName: draft.sourceName,
    textEmpty: draft.status === 'READY' && !normalizeLeafletText(draft.rawText ?? ''),
    files: toStoredFiles(draft.files).map(({ name, contentType }, index) => ({ index, name, contentType })),
    createdAt: draft.createdAt as unknown as string,
    createdBy: { id: creatorId, name: names.get(creatorId) ?? '' },
  };
}
