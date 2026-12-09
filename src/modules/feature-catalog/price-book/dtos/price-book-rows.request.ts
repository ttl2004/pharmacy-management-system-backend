import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsArray, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

/** Trần cho "Xuất file": FE xin cả bảng một lần (100000), nên vượt xa trần 100 của danh sách thường. */
const MAX_PAGE_SIZE = 100_000;
/** Cùng trần trang với danh sách thường — `(page - 1) * pageSize` không tràn. */
const MAX_PAGE = 10_000;
/** `product_units.sale_price` là `Int` (PostgreSQL int4). */
const MAX_PRICE = 1_000_000_000;

/** FE gửi mảng dạng chuỗi nối dấu phẩy (`a,b,c`); nhận cả mảng thật. */
const toList = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
    : value;
const toNumber = ({ value }: { value: unknown }) => (value === undefined || value === '' ? undefined : Number(value));

/** Bộ lọc dòng giá chung của `GET /price-book/rows` và `/grouped-rows`. */
export class PriceRowsFilterRequest {
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @IsString({ each: true })
  @ApiPropertyOptional({
    type: String,
    description: 'Mã hàng chọn sẵn, nối dấu phẩy (khớp đúng, không phân biệt hoa thường)',
  })
  codes?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional({ description: 'Mã hàng chứa chuỗi này' })
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  @ApiPropertyOptional({ description: 'Tên hàng chứa chuỗi này' })
  name?: string;

  @IsOptional()
  @Transform(toList)
  @IsArray()
  @IsUUID('all', { each: true })
  @ApiPropertyOptional({ type: String, description: 'Id nhóm hàng, nối dấu phẩy' })
  categoryIds?: string[];
}

export class PriceRowsQuery extends PriceRowsFilterRequest {
  @IsOptional()
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  @ApiPropertyOptional({ example: 1, maximum: MAX_PAGE })
  page?: number;

  @IsOptional()
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  @ApiPropertyOptional({ example: 15, maximum: MAX_PAGE_SIZE })
  pageSize?: number;
}

/** `drugId` = id sản phẩm, `unitId` = id đơn vị tính (bảng `units`), không phải id dòng đơn vị bán. */
export class SetGeneralPriceRequest {
  @IsUUID()
  @ApiProperty()
  drugId: string;

  @IsUUID()
  @ApiProperty()
  unitId: string;

  @IsInt({ message: 'Giá phải là số nguyên' })
  @Min(1, { message: 'Giá tối thiểu là 1 đồng' })
  @Max(MAX_PRICE, { message: `Giá tối đa ${MAX_PRICE.toLocaleString('en-US')} đồng` })
  @ApiProperty({ example: 25000 })
  price: number;
}
