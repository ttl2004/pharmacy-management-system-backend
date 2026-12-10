import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class FindProductToolRequest {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @ApiProperty({ example: 'panadol' })
  tuKhoa: string;
}

const trimEach = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value.map((item: unknown) => trim({ value: item })) : value;

export class SuggestDrugToolRequest {
  @Transform(trimEach)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(100, { each: true })
  @ApiProperty({ type: [String], example: ['paracetamol'] })
  hoatChat: string[];

  @IsOptional()
  @Transform(trimEach)
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(100, { each: true })
  @ApiPropertyOptional({ type: [String], description: 'Hàng chứa một trong các hoạt chất này bị loại.' })
  tranhHoatChat?: string[];
}

export class StockLookupToolRequest {
  @IsUUID()
  @ApiProperty()
  productId: string;
}

/** Dòng giỏ RAG chuyển lại từ ngữ cảnh lượt hỏi. */
export class CustomerHealthCartLine {
  @IsUUID()
  @ApiProperty()
  productId: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(50)
  @ApiPropertyOptional({ description: 'Nhãn "Mua cho" của dòng.' })
  forWhom?: string;
}

/** Khách không nằm trong body: route đọc khách từ vé công cụ (BE đã kiểm quyền khi dựng ngữ cảnh). */
export class CustomerHealthToolRequest {
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CustomerHealthCartLine)
  @ApiProperty({ type: [CustomerHealthCartLine] })
  cart: CustomerHealthCartLine[];
}

export class InteractionCheckToolRequest {
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(20)
  @IsUUID(undefined, { each: true })
  @ApiProperty({ type: [String] })
  productIds: string[];
}
