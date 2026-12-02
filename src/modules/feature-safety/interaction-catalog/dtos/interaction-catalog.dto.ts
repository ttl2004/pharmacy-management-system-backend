import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { AbstractBaseQuery } from 'src/providers/abstract-base/abstract-base.query';
import { NOTE_KINDS, type NoteKind } from '../interaction-note-key';

export const PAIR_LEVELS = ['Major', 'Moderate', 'Minor', 'Unknown'] as const;
export const ITEM_SEVERITIES = ['Major', 'Moderate', 'Minor'] as const;
/** Bộ lọc của danh sách ánh xạ (dùng chung tham số `level`): đã khớp hoạt chất / chưa khớp / cần xem lại. */
export const MAPPING_STATUSES = ['MATCHED', 'UNMATCHED', 'REVIEW'] as const;

/** Bộ lọc dùng chung của các danh sách. `level` chỉ nhận giá trị hợp lệ của từng danh sách (service kiểm tra). */
export class InteractionCatalogQuery extends AbstractBaseQuery {
  @ApiPropertyOptional({
    description:
      'Mức độ: Major | Moderate | Minor | Unknown (cặp hoạt chất). Danh sách ánh xạ: MATCHED | UNMATCHED | REVIEW.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  level?: string;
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
