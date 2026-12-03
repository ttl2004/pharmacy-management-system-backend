import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DrugSyncItemAction, DrugSyncKind } from '@prisma/client';
import { IsBoolean, IsEnum, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { AbstractBaseQuery } from 'src/providers/abstract-base/abstract-base.query';

/** Trần `limit`: lớn hơn tổng nguồn (~55 nghìn) một chút, chỉ để chặn giá trị vô nghĩa. */
export const MAX_SYNC_LIMIT = 100_000;

export class CreateDrugSyncRequest {
  @IsEnum(DrugSyncKind)
  @ApiProperty({
    enum: DrugSyncKind,
    description:
      'FULL = toàn bộ, INCREMENTAL = thay đổi từ lần thành công gần nhất, UNITS = chỉ danh mục phụ (đơn vị, nhóm thuốc, quốc gia, đường dùng)',
  })
  kind!: DrugSyncKind;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    type: Boolean,
    description:
      'Vẫn ghi khi lần đồng bộ này sẽ chuyển INACTIVE quá 10% thuốc đang hoạt động (đã kiểm tra nguồn là đúng)',
  })
  force?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_SYNC_LIMIT)
  @ApiPropertyOptional({ description: 'Chỉ để thử: số thuốc tối đa tải về. Có `limit` thì không chuyển INACTIVE.' })
  limit?: number;
}

export const DRUG_SYNC_SCOPES = ['DRUGS', 'UNITS'] as const;
export type DrugSyncScope = (typeof DRUG_SYNC_SCOPES)[number];

export const DRUG_SYNC_BUCKETS = ['OPEN', 'FINISHED'] as const;
export type DrugSyncBucket = (typeof DRUG_SYNC_BUCKETS)[number];

/** Lịch sử run: lọc theo nhóm (`DRUGS` / `UNITS`) và trạng thái mở / đã kết thúc (`OPEN` / `FINISHED`). */
export class DrugSyncRunsQuery extends AbstractBaseQuery {
  @IsOptional()
  @IsIn(DRUG_SYNC_SCOPES)
  @ApiPropertyOptional({ enum: DRUG_SYNC_SCOPES, description: 'Bỏ trống = tất cả; DRUGS = thuốc; UNITS = đơn vị tính' })
  scope?: DrugSyncScope;

  @IsOptional()
  @IsIn(DRUG_SYNC_BUCKETS)
  @ApiPropertyOptional({
    enum: DRUG_SYNC_BUCKETS,
    description:
      'Bỏ trống = tất cả; OPEN = đang tiến hành/tạm dừng; FINISHED = đã kết thúc (thành công/đã dừng/thất bại)',
  })
  bucket?: DrugSyncBucket;
}

/** Danh sách thuốc/đơn vị của một đợt: lọc theo kết quả (`action`), tìm theo mã/tên/số đăng ký (`search`). */
export const DRUG_SYNC_ITEM_MAPPINGS = ['LINKED', 'CREATED', 'UNMAPPED'] as const;
export type DrugSyncItemMapping = (typeof DRUG_SYNC_ITEM_MAPPINGS)[number];

export class DrugSyncRunItemsQuery extends AbstractBaseQuery {
  @IsOptional()
  @IsEnum(DrugSyncItemAction)
  @ApiPropertyOptional({ enum: DrugSyncItemAction, description: 'Bỏ trống = mọi kết quả' })
  action?: DrugSyncItemAction;

  @IsOptional()
  @IsIn(DRUG_SYNC_ITEM_MAPPINGS)
  @ApiPropertyOptional({
    enum: DRUG_SYNC_ITEM_MAPPINGS,
    description:
      'Chỉ đợt đơn vị tính: LINKED = tự ghép theo tên vào đơn vị nội bộ sẵn có, CREATED = tự tạo đơn vị nội bộ, UNMAPPED = đơn vị quốc gia hiện đang hiệu lực mà chưa ghép nội bộ. Bỏ trống = không lọc',
  })
  mapping?: DrugSyncItemMapping;
}

/** Cảnh báo của một đợt: phân trang (`page`/`limit`), tìm theo nội dung bằng `search` (không phân biệt hoa thường). */
export class DrugSyncRunWarningsQuery extends AbstractBaseQuery {}

export class DrugSyncRunWarningDto {
  @ApiProperty({ example: '123', description: 'Id dòng cảnh báo (chuỗi số, tăng dần theo thứ tự phát sinh)' })
  id!: string;

  @ApiProperty({ example: 'Cắt name của thuốc ABC từ 300 xuống 250 ký tự' })
  message!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class DrugSyncRunWarningsResponse {
  @ApiProperty({ type: [DrugSyncRunWarningDto] })
  hits!: DrugSyncRunWarningDto[];

  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() totalPages!: number;
  @ApiProperty() limit!: number;
}
