import { ApiPropertyOptional } from '@nestjs/swagger';
import { DrugSource, RecordStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsIn, IsOptional } from 'class-validator';
import { AbstractBaseQuery } from 'src/providers/abstract-base/abstract-base.query';
import { toBoolean } from '../../product/dtos/product.query';

/** Cấp độ HDSD của thuốc, từ cao xuống thấp. */
export const DRUG_LEAFLET_LEVELS = ['EXTRACTED', 'ATTACHED', 'NONE'] as const;
export type DrugLeafletLevel = (typeof DRUG_LEAFLET_LEVELS)[number];

/** `"EXTRACTED,NONE"` (hoặc lặp tham số) -> mảng đã tách/bỏ trống/bỏ trùng; chuỗi trống -> undefined (= tất cả). */
export const toLeafletLevels = ({ value }: { value: unknown }): unknown[] | undefined => {
  if (value === undefined || value === null) return undefined;
  const parts = (Array.isArray(value) ? (value as unknown[]) : [value]).flatMap((item) =>
    typeof item === 'string' ? item.split(',').map((part) => part.trim()) : [item],
  );
  const levels = [...new Set(parts.filter((part) => part !== ''))];
  return levels.length ? levels : undefined;
};

export class DrugQuery extends AbstractBaseQuery {
  @IsOptional()
  @IsEnum(RecordStatus)
  @ApiPropertyOptional({ enum: RecordStatus, description: 'INACTIVE = thuốc đã rút khỏi danh mục nguồn' })
  status?: RecordStatus;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  @ApiPropertyOptional({ type: Boolean, description: 'Lọc thuốc kê đơn' })
  isPrescription?: boolean;

  @IsOptional()
  @IsEnum(DrugSource)
  @ApiPropertyOptional({
    enum: DrugSource,
    description: 'DQG = từ CSDL Dược quốc gia, MANUAL = tự thêm (form hoặc ảnh tờ HDSD)',
  })
  source?: DrugSource;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description: 'true = xếp thuốc đã có HDSD lên đầu (EXTRACTED, ATTACHED, NONE) rồi mới theo `sort`',
  })
  leafletPriority?: boolean;

  @IsOptional()
  @Transform(toLeafletLevels)
  @IsIn(DRUG_LEAFLET_LEVELS, { each: true })
  @ApiPropertyOptional({
    type: String,
    example: 'EXTRACTED,ATTACHED',
    description:
      'Cấp độ HDSD, nối dấu phẩy: EXTRACTED (đã trích trường), ATTACHED (đã gắn HDSD, chưa trích), NONE (chưa có). ' +
      'Chỉ giữ thuốc thuộc các cấp đó; trống = tất cả; giá trị khác → 400.',
  })
  leafletLevels?: DrugLeafletLevel[];
}
