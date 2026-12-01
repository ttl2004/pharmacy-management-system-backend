import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MAX_PAGE_LIMIT } from 'src/providers/abstract-base/abstract-base.query';

/**
 * Phạm vi tìm hàng ở màn soạn phiếu kho:
 * - `chain`: toàn danh mục chuỗi (hàng đang kinh doanh) — Nhập hàng.
 * - `branch-known`: hàng ĐÃ CÓ lô ở chi nhánh, kể cả tồn 0 — Kiểm kho.
 * - `branch-in-stock`: hàng còn lô tồn > 0 ở chi nhánh — Xuất huỷ, Xuất dùng nội bộ, Trả hàng NCC.
 */
export const BRANCH_PRODUCT_SEARCH_SCOPES = ['chain', 'branch-known', 'branch-in-stock'] as const;
export type BranchProductSearchScope = (typeof BRANCH_PRODUCT_SEARCH_SCOPES)[number];

/** Số mã tối đa một lần tra (file Excel). */
export const MAX_RESOLVE_CODES = 2000;
/** Trần thô của mảng gửi lên (trước khi bỏ trùng) — chặn body quá lớn; vượt `MAX_RESOLVE_CODES` mã khác nhau → 1002. */
const MAX_RESOLVE_RAW = 10_000;

export const DEFAULT_SEARCH_LIMIT = 20;

export class BranchProductSearchQuery {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @ApiPropertyOptional({
    description:
      'Từ khoá: khớp mã hàng, tên, mã vạch (cả mã vạch đơn vị), số đăng ký. Không phân biệt hoa thường/dấu ở tên. Bỏ trống = không lọc chữ',
  })
  q?: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({
    description:
      'Chi nhánh. PM/nhân viên: bỏ trống = chi nhánh mình, chi nhánh khác → 1506. ADMIN/SUPER_ADMIN bỏ trống = toàn chuỗi (tồn cộng cả chuỗi)',
  })
  branchId?: string;

  @IsIn(BRANCH_PRODUCT_SEARCH_SCOPES)
  @ApiProperty({ enum: BRANCH_PRODUCT_SEARCH_SCOPES })
  scope!: BranchProductSearchScope;

  @IsOptional()
  @Transform(({ value }) => (value === undefined || value === '' ? undefined : Number(value)))
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_LIMIT)
  @ApiPropertyOptional({ default: DEFAULT_SEARCH_LIMIT, maximum: MAX_PAGE_LIMIT, description: 'Số gợi ý tối đa' })
  limit?: number;
}

export class ResolveBranchProductsBody {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Chi nhánh (quy tắc như `GET /stock/branch-products/search`)' })
  branchId?: string;

  @IsIn(BRANCH_PRODUCT_SEARCH_SCOPES)
  @ApiProperty({ enum: BRANCH_PRODUCT_SEARCH_SCOPES })
  scope!: BranchProductSearchScope;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_RESOLVE_RAW)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  @ApiProperty({
    type: [String],
    description: `Mã hàng (hoặc mã vạch) mỗi dòng Excel. Cắt khoảng trắng, bỏ trống, bỏ trùng (không phân biệt hoa thường); tối đa ${MAX_RESOLVE_CODES} mã khác nhau, vượt → 400 (1002)`,
  })
  codes!: string[];
}

const HIT_EXAMPLE = {
  id: '6f1c2a54-0d9b-4c55-9a51-3f3c1f0b7a10',
  code: 'SP0001',
  name: 'Paraichi 500MG',
  barcode: '8936000000011',
  registrationNumber: '893100127126',
  image: '/uploads/products/sp0001.jpg',
  type: 'DRUG',
  status: 'ACTIVE',
  unit: { id: 'c0ffee00-0000-4000-8000-000000000001', code: 'VIEN', name: 'Viên' },
  qtyOnHand: 480,
  hasLot: true,
  lastPurchaseCost: 700,
  avgCost: 650,
};

export const BRANCH_PRODUCT_SEARCH_EXAMPLE = {
  hits: [HIT_EXAMPLE],
  limit: 20,
  hasMore: false,
  branchId: 'b807ae68-cd6f-4bac-b413-faa8a10e91c7',
  scope: 'branch-in-stock',
};

export const BRANCH_PRODUCT_RESOLVE_EXAMPLE = {
  branchId: 'b807ae68-cd6f-4bac-b413-faa8a10e91c7',
  scope: 'branch-in-stock',
  total: 3,
  items: [
    { code: 'SP0001', status: 'found', matchedBy: 'code', drug: HIT_EXAMPLE },
    { code: '8936000000011', status: 'out_of_stock', matchedBy: 'barcode', drug: { ...HIT_EXAMPLE, qtyOnHand: 0 } },
    { code: 'KHONGCO', status: 'not_found', matchedBy: null },
  ],
};
