import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
import { AbstractBaseQuery } from 'src/providers/abstract-base/abstract-base.query';

export const DQG_TX_STATUSES = [
  'not_sent',
  'skipped',
  'accepted',
  'processing',
  'completed',
  'error',
  'rejected',
] as const;
export type DqgTxStatus = (typeof DQG_TX_STATUSES)[number];

export const DQG_DOC_TYPES = ['stock_in', 'stock_out', 'stock_taking'] as const;
export type DqgDocType = (typeof DQG_DOC_TYPES)[number];

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Danh sách giao dịch liên thông; `search` theo mã chứng từ hoặc mã giao dịch DQG. */
export class DqgTransactionsQuery extends AbstractBaseQuery {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional()
  branchId?: string;

  @IsOptional()
  @IsIn(DQG_TX_STATUSES)
  @ApiPropertyOptional({ enum: DQG_TX_STATUSES })
  status?: DqgTxStatus;

  @IsOptional()
  @IsIn(DQG_DOC_TYPES)
  @ApiPropertyOptional({ enum: DQG_DOC_TYPES })
  docType?: DqgDocType;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Id chứng từ gốc (phiếu nhập, đơn hàng, phiếu điều chỉnh…).' })
  docId?: string;

  @IsOptional()
  @Matches(DATE_ONLY, { message: 'from phải có dạng YYYY-MM-DD' })
  @ApiPropertyOptional({ example: '2026-11-01', description: 'Từ ngày tạo (giờ Việt Nam), gồm cả đầu.' })
  from?: string;

  @IsOptional()
  @Matches(DATE_ONLY, { message: 'to phải có dạng YYYY-MM-DD' })
  @ApiPropertyOptional({ example: '2026-11-30', description: 'Đến ngày tạo (giờ Việt Nam), gồm cả cuối.' })
  to?: string;
}

/** Gửi nhiều phiếu: không `ids` = mọi phiếu chưa gửi trong phạm vi (và chi nhánh `branchId` nếu có). */
export class DqgSendRequest {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  @ApiPropertyOptional({ type: [String], description: 'Id các phiếu cần gửi; bỏ trống = tất cả phiếu chưa gửi.' })
  ids?: string[];

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Giới hạn theo chi nhánh khi không truyền `ids`.' })
  branchId?: string;
}

/** Kiểm tra nhiều phiếu: không `ids` = mọi phiếu đang chờ kết quả (ACCEPTED) trong phạm vi. */
export class DqgCheckRequest extends DqgSendRequest {}
