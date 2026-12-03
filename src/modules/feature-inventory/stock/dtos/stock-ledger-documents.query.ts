import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { StockRefType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import { IsDateOnly } from 'src/common/validators/is-date-only.validator';
import { StockLedgerType, StockLedgerTypeFilter } from '../ledger/ledger-type';

const toInt = ({ value }: { value: unknown }) => (value === undefined ? value : Number(value));

/** Số nhóm tối đa mỗi lần "Xem thêm" của sổ kho gom theo phiếu. */
export const LEDGER_DOCUMENTS_MAX_LIMIT = 50;
export const LEDGER_DOCUMENTS_DEFAULT_LIMIT = 20;

/** Danh sách sổ kho gom theo phiếu — con trỏ ("Xem thêm"), không phân trang số, không đếm tổng. */
export class StockLedgerDocumentsQuery {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({
    description: 'PM/nhân viên: bỏ trống hoặc đúng chi nhánh mình, khác → 1506. ADMIN bỏ trống = toàn chuỗi.',
  })
  branchId?: string;

  @IsOptional()
  @IsEnum(StockLedgerTypeFilter)
  @ApiPropertyOptional({
    enum: Object.values(StockLedgerTypeFilter),
    description:
      'Loại biến động hiển thị. `STOCK_TAKE` = Kiểm kho, `INTERNAL_USE` = Xuất dùng nội bộ; `ADJUST` (giá trị cũ) = cả hai.',
  })
  type?: StockLedgerTypeFilter;

  @IsOptional()
  @IsEnum(StockRefType)
  @ApiPropertyOptional({ enum: StockRefType, description: 'Loại chứng từ nguồn' })
  refType?: StockRefType;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Id chứng từ nguồn' })
  refId?: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({
    description:
      'Chỉ nhóm có bút toán của hàng này (số liệu nhóm chỉ tính hàng đó). Xem thẻ kho từng dòng nên dùng `GET /stock/movements`.',
  })
  productId?: string;

  @IsOptional()
  @IsDateOnly()
  @ApiPropertyOptional({ example: '2026-12-01', description: 'Từ ngày (giờ VN), tính theo thời điểm bút toán' })
  fromDate?: string;

  @IsOptional()
  @IsDateOnly()
  @ApiPropertyOptional({ example: '2026-12-31', description: 'Đến hết ngày (giờ VN)' })
  toDate?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({ description: 'Gửi lại nguyên văn `nextCursor` của trang trước' })
  cursor?: string;

  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(LEDGER_DOCUMENTS_MAX_LIMIT)
  @ApiPropertyOptional({ default: LEDGER_DOCUMENTS_DEFAULT_LIMIT, maximum: LEDGER_DOCUMENTS_MAX_LIMIT })
  limit: number = LEDGER_DOCUMENTS_DEFAULT_LIMIT;
}

/** Chi tiết một nhóm sổ kho (một phiếu + một loại hiển thị). */
export class StockLedgerDocumentDetailQuery {
  @IsUUID()
  @ApiProperty()
  branchId: string;

  @IsEnum(StockRefType)
  @ApiProperty({ enum: StockRefType })
  refType: StockRefType;

  @IsUUID()
  @ApiProperty()
  refId: string;

  @IsEnum(StockLedgerType)
  @ApiProperty({
    enum: Object.values(StockLedgerType),
    description: 'Loại hiển thị của nhóm (`type` của dòng danh sách)',
  })
  group: StockLedgerType;
}
