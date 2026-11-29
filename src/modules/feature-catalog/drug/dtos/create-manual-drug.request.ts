import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min, ValidateIf, ValidateNested } from 'class-validator';
import { DuplicateResolutionRequest, ManualDrugInput } from '../../drug-leaflet/dtos/manual-drug.request';

/**
 * Thêm thuốc MANUAL vào danh mục (`POST /drug`): thông tin thuốc, kèm bản nháp tờ HDSD nếu form được điền từ ảnh.
 * Không tạo hàng hoá - hàng hoá tạo riêng và trỏ `drugId` về thuốc này.
 */
export class CreateManualDrugRequest extends ManualDrugInput {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Bản nháp tờ HDSD (READY) đã dùng để điền form; lưu xong bản nháp chuyển SAVED' })
  leafletDraftId?: string;

  @ValidateIf((o: CreateManualDrugRequest) => Boolean(o.leafletDraftId))
  @IsInt()
  @Min(1)
  @Max(5)
  @ApiPropertyOptional({ minimum: 1, maximum: 5, description: 'Chấm sao kết quả đọc ảnh, bắt buộc khi có `leafletDraftId`' })
  rating?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => DuplicateResolutionRequest)
  @ApiPropertyOptional({
    type: DuplicateResolutionRequest,
    description: 'Gửi lại sau lỗi 1617 (trùng số đăng ký thuốc MANUAL): chỉ nhận OVERWRITE_MANUAL, ghi đè thuốc đó',
  })
  resolution?: DuplicateResolutionRequest;
}
