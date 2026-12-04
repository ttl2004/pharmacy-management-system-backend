import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { DuplicateResolutionRequest, ManualDrugInput } from '../../drug-leaflet/dtos/manual-drug.request';

/**
 * Thêm thuốc MANUAL vào danh mục (`POST /drug`): thông tin thuốc, kèm bản nháp tờ HDSD đã duyệt nếu form được điền từ đó.
 * Không tạo hàng hoá - hàng hoá tạo riêng và trỏ `drugId` về thuốc này.
 */
export class CreateManualDrugRequest extends ManualDrugInput {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Bản nháp tờ HDSD (APPROVED); lưu xong bản duyệt thành version, bản nháp chuyển SAVED' })
  leafletDraftId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => DuplicateResolutionRequest)
  @ApiPropertyOptional({
    type: DuplicateResolutionRequest,
    description: 'Gửi lại sau lỗi 1617 (trùng số đăng ký thuốc MANUAL): chỉ nhận OVERWRITE_MANUAL, ghi đè thuốc đó',
  })
  resolution?: DuplicateResolutionRequest;
}
