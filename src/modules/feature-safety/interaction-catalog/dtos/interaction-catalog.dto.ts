import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { AbstractBaseQuery } from 'src/providers/abstract-base/abstract-base.query';
import { NOTE_KINDS, type NoteKind } from '../interaction-note-key';

export const PAIR_LEVELS = ['Major', 'Moderate', 'Minor', 'Unknown'] as const;
export const ITEM_SEVERITIES = ['Major', 'Moderate', 'Minor'] as const;
/** Bộ lọc của danh sách ánh xạ (dùng chung tham số `level`): đã khớp hoạt chất / chưa khớp / cần xem lại. */
export const MAPPING_STATUSES = ['MATCHED', 'UNMATCHED', 'REVIEW'] as const;

/**
 * Trần số trang riêng của danh mục tương tác: bảng cặp hoạt chất khoảng 235 nghìn dòng, 10 dòng mỗi trang là hơn 23 nghìn
 * trang, vượt trần chung `MAX_PAGE`.
 */
export const CATALOG_MAX_PAGE = 100_000;

/** Bộ lọc dùng chung của các danh sách. `level` chỉ nhận giá trị hợp lệ của từng danh sách (service kiểm tra). */
export class InteractionCatalogQuery extends OmitType(AbstractBaseQuery, ['page'] as const) {
  @ApiPropertyOptional({ example: 1, description: 'Số trang' })
  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(CATALOG_MAX_PAGE)
  page: number = 1;

  @ApiPropertyOptional({
    description: 'true = chỉ thuốc có trong hàng hoá đang bán (dùng cho `mappings` và `drug-pairs`).',
  })
  @IsOptional()
  @Transform(({ obj }) => String((obj as Record<string, unknown>).goodsOnly) === 'true')
  @IsBoolean()
  goodsOnly?: boolean;

  @ApiPropertyOptional({
    description:
      'Mức độ: Major | Moderate | Minor | Unknown (cặp hoạt chất). Danh sách ánh xạ: MATCHED | UNMATCHED | REVIEW.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  level?: string;
}

/** Tra thuốc tương tác với một thuốc đã chọn. */
export class DrugPairsQuery extends InteractionCatalogQuery {
  @ApiProperty({ description: 'Số đăng ký của thuốc đã chọn.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  registrationNumber!: string;
}

export const NOTE_MAX_LENGTH = 2000;

export class SaveInteractionNoteRequest {
  @ApiProperty({ enum: NOTE_KINDS })
  @IsIn(NOTE_KINDS as readonly string[])
  kind!: NoteKind;

  @ApiProperty({ description: 'Khoá ghi chú mà API danh sách trả về (`noteKey`).' })
  @IsString()
  @MaxLength(300)
  refKey!: string;

  @ApiProperty({ description: 'Nội dung ghi chú. Để trống = xoá ghi chú.', maxLength: NOTE_MAX_LENGTH })
  @IsString()
  @MaxLength(NOTE_MAX_LENGTH)
  content!: string;

  @ApiProperty({
    description: 'Phiên bản đang xem; 0 nếu dòng chưa có ghi chú. Lệch phiên bản → 1807 (có người vừa sửa).',
  })
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  expectedVersion!: number;
}

export class DeleteOrphanNoteQuery {
  @ApiProperty({ description: 'Phiên bản ghi chú đang xem; lệch → 1807.' })
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  expectedVersion!: number;
}
