import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RecordStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { IsDateOnly } from 'src/common/validators/is-date-only.validator';
import { toVietnamPhone } from 'src/common/utils/string-transform.util';
import { VIETNAM_PHONE_PATTERN } from 'src/common/utils/phone.util';
import { CUSTOMER_MAX_PAGE_SIZE } from '../../core/customer.constants';

const toInt = ({ value }: { value: unknown }) => (value === '' || value === undefined ? undefined : Number(value));

/** Chi nhánh đang xem (ADMIN toàn chuỗi chọn; nhân viên chi nhánh chỉ được là chi nhánh mình). */
export class CustomerBranchQuery {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh đang xem. Nhân viên chi nhánh bỏ trống = chi nhánh mình.' })
  branchId?: string;
}

export class CustomerQuery extends CustomerBranchQuery {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional({ description: 'Tìm theo mã, tên hoặc SĐT' })
  keyword?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== 'none')
  @IsUUID(undefined, { message: 'groupId phải là uuid hoặc "none"' })
  @ApiPropertyOptional({ description: 'Id nhóm khách, hoặc "none" = chưa có nhóm (cần chọn chi nhánh)' })
  groupId?: string;

  @IsOptional()
  @IsEnum(RecordStatus)
  @ApiPropertyOptional({ enum: RecordStatus })
  status?: RecordStatus;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Người tạo' })
  createdBy?: string;

  @IsOptional()
  @IsDateOnly()
  @ApiPropertyOptional({ example: '2026-12-01' })
  createdFrom?: string;

  @IsOptional()
  @IsDateOnly()
  @ApiPropertyOptional({ example: '2026-12-31' })
  createdTo?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({ description: '"field:asc|desc", field: code, name, totalSales, createdAt. Mặc định createdAt:desc' })
  sort?: string;

  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(10_000)
  @ApiPropertyOptional({ default: 1 })
  page: number = 1;

  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(CUSTOMER_MAX_PAGE_SIZE)
  @ApiPropertyOptional({ default: 20, maximum: CUSTOMER_MAX_PAGE_SIZE })
  pageSize: number = 20;
}

export class CustomerSearchQuery extends CustomerBranchQuery {
  @IsString()
  @MaxLength(100)
  @ApiProperty({ description: 'Tên hoặc một phần SĐT (chỉ khách đã liên kết chi nhánh)' })
  q: string;
}

export class CustomerLookupQuery extends CustomerBranchQuery {
  @Transform(toVietnamPhone)
  @Matches(VIETNAM_PHONE_PATTERN, { message: 'phone phải là SĐT Việt Nam' })
  @ApiProperty({ description: 'Trọn SĐT, khớp trong pool chung' })
  phone: string;
}

/** Phân trang lịch sử đơn của khách. */
export class CustomerOrdersQuery extends CustomerBranchQuery {
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(10_000)
  @ApiPropertyOptional({ default: 1 })
  page: number = 1;

  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(CUSTOMER_MAX_PAGE_SIZE)
  @ApiPropertyOptional({ default: 20, maximum: CUSTOMER_MAX_PAGE_SIZE })
  pageSize: number = 20;
}
