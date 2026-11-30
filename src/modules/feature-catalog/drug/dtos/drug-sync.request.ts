import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DrugSyncItemAction, DrugSyncKind } from '@prisma/client';
import { IsBoolean, IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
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

/** Lịch sử run: chỉ cần `page`/`limit` của lớp cơ sở. */
export class DrugSyncRunsQuery extends AbstractBaseQuery {}

/** Danh sách thuốc/đơn vị của một đợt: lọc theo kết quả (`action`), tìm theo mã/tên/số đăng ký (`search`). */
export class DrugSyncRunItemsQuery extends AbstractBaseQuery {
  @IsOptional()
  @IsEnum(DrugSyncItemAction)
  @ApiPropertyOptional({ enum: DrugSyncItemAction, description: 'Bỏ trống = mọi kết quả' })
  action?: DrugSyncItemAction;
}
