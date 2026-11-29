import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { toBoolean } from '../../product/dtos/product.query';

export class DqgMappingsQuery {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional({ description: 'Tìm theo mã, tên hàng, hoạt chất, số đăng ký' })
  q?: string;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  @ApiPropertyOptional({ type: Boolean, description: 'Chỉ hàng chưa ghép đủ mã' })
  onlyUnmapped?: boolean;

  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({ description: 'Có `page` thì trả dạng phân trang, không thì trả mảng đầy đủ' })
  page?: number;

  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(200)
  @ApiPropertyOptional({ description: 'Số dòng mỗi trang (mặc định 50), chỉ dùng khi có `page`' })
  limit?: number;
}

export class DqgNationalDrugsQuery {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional({ description: 'Tìm theo tên, số đăng ký, hoạt chất, mã thuốc quốc gia' })
  q?: string;
}

export class SaveMappingUnitRequest {
  @IsUUID()
  @ApiProperty({ description: 'Đơn vị tính (units.id) của hàng hoá' })
  unitId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  @ApiProperty({ description: 'Mã đơn vị CSDL Dược' })
  nationalUnitId: string;
}

export class SaveMappingRequest {
  @IsUUID()
  @ApiProperty({ description: 'Hàng hoá loại thuốc (products.id)' })
  drugId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @ApiProperty({ description: 'Mã thuốc quốc gia (drugs.code của thuốc DQG)' })
  nationalDrugId: string;

  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => SaveMappingUnitRequest)
  @ApiProperty({ type: [SaveMappingUnitRequest] })
  units: SaveMappingUnitRequest[];
}
