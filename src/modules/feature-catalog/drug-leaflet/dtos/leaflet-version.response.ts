import { ApiProperty } from '@nestjs/swagger';
import { DrugLeafletVersion, LeafletErrorTag, LeafletExtractionMethod, LeafletFileKind } from '@prisma/client';
import { toStoredFiles } from '../leaflet-file-store';
import type { LeafletFieldDiff } from '../leaflet-field-diff';
import type { LeafletTextMetrics } from '../leaflet-text-metrics';
import { DrugLeafletDraftCreatorResponse, LeafletFileResponse } from './drug-leaflet-draft.response';

export class LeafletVersionSummary {
  @ApiProperty() id: string;
  @ApiProperty() drugId: string;
  @ApiProperty({ description: 'Số lớn nhất là bản đang dùng' }) version: number;
  @ApiProperty({ enum: LeafletFileKind }) fileKind: LeafletFileKind;
  @ApiProperty({ enum: LeafletExtractionMethod, nullable: true }) method: LeafletExtractionMethod | null;
  @ApiProperty({ type: Number, nullable: true, minimum: 1, maximum: 5, description: 'Null với version nhập từ file' })
  rating: number | null;
  @ApiProperty({ enum: LeafletErrorTag, isArray: true }) errorTags: LeafletErrorTag[];
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' }, nullable: true })
  textMetrics: LeafletTextMetrics | null;
  @ApiProperty({ type: String, nullable: true, description: 'Nguồn nhập text hàng loạt; null nếu duyệt qua bản nháp' })
  importSource: string | null;
  @ApiProperty({ type: DrugLeafletDraftCreatorResponse }) approvedBy: DrugLeafletDraftCreatorResponse;
  @ApiProperty({ description: 'ISO 8601' }) approvedAt: string;
  @ApiProperty({ description: 'ISO 8601' }) attachedAt: string;
}

export class LeafletVersionDetail extends LeafletVersionSummary {
  @ApiProperty() isLatest: boolean;
  @ApiProperty({ type: [LeafletFileResponse] }) files: LeafletFileResponse[];
  @ApiProperty({ type: String, nullable: true }) engine: string | null;
  @ApiProperty() rawText: string;
  @ApiProperty() approvedText: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) finalFields: Record<string, string> | null;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) fieldDiff: LeafletFieldDiff | null;
}

/** Ngày giữ `Date` (ép kiểu): `TransformInterceptor` đổi sang ISO 8601 khi trả ra. */
export function toVersionSummary(row: DrugLeafletVersion, names: Map<string, string>): LeafletVersionSummary {
  return {
    id: row.id,
    drugId: row.drugId ?? '',
    version: row.version ?? 0,
    fileKind: row.fileKind,
    method: row.method,
    rating: row.rating,
    errorTags: row.errorTags,
    textMetrics: row.textMetrics as unknown as LeafletTextMetrics | null,
    importSource: row.importSource,
    approvedBy: { id: row.approvedBy, name: names.get(row.approvedBy) ?? '' },
    approvedAt: row.approvedAt as unknown as string,
    attachedAt: row.attachedAt as unknown as string,
  };
}

export function toVersionDetail(row: DrugLeafletVersion, names: Map<string, string>, isLatest: boolean): LeafletVersionDetail {
  return {
    ...toVersionSummary(row, names),
    isLatest,
    files: toStoredFiles(row.files).map(({ name, contentType }, index) => ({ index, name, contentType })),
    engine: row.engine,
    rawText: row.rawText,
    approvedText: row.approvedText,
    note: row.note,
    finalFields: row.finalFields as Record<string, string> | null,
    fieldDiff: row.fieldDiff as unknown as LeafletFieldDiff | null,
  };
}
