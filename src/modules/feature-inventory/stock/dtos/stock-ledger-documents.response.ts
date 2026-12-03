import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { StockRefType } from '@prisma/client';
import { StockLedgerType } from '../ledger/ledger-type';

class BranchRef {
  @ApiProperty() id: string;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
}

class UserRef {
  @ApiProperty() id: string;
  @ApiProperty() fullName: string;
}

export class LedgerDocumentRef {
  @ApiProperty({ enum: StockRefType }) refType: StockRefType;
  @ApiProperty() refId: string;
  @ApiPropertyOptional({ nullable: true, description: 'Mã chứng từ (PN…, HD…); null khi chứng từ không còn' })
  code: string | null;
  @ApiProperty({ example: 'Phiếu nhập PN000005' }) label: string;
  @ApiPropertyOptional({
    nullable: true,
    enum: [
      'sales_order',
      'goods_receipt',
      'purchase_return',
      'stock_count',
      'disposal',
      'internal_use',
      'stock_transfer',
    ],
    description: 'Màn để FE mở chứng từ; null = không có màn (tồn đầu hàng)',
  })
  screen: string | null;
  @ApiPropertyOptional({
    nullable: true,
    example: '2026-12-03',
    description: 'Ngày để lọc danh sách màn đích (giờ VN)',
  })
  date: string | null;
  @ApiProperty({
    description:
      'Chứng từ gốc đã huỷ (phiếu nhập, hoá đơn, chuyển kho, phiếu điều chỉnh); loại không có khái niệm huỷ (tồn đầu hàng) = false',
  })
  cancelled: boolean;
  @ApiPropertyOptional({
    nullable: true,
    example: '2026-12-03T08:15:00.000Z',
    description: 'Thời điểm huỷ (ISO); null khi chưa huỷ',
  })
  cancelledAt: string | null;
}

export class LedgerDqgState {
  @ApiProperty({
    enum: ['SENT', 'SENDING', 'PENDING', 'ERROR', 'OUT_OF_SCOPE', 'BEFORE_CONNECTION', 'DISCONNECTED'],
    description:
      'SENT đã gửi · SENDING đang gửi/chờ kết quả · PENDING chưa gửi (hoặc chứng từ đổi, sẽ gửi lại; kể cả chưa có lượt gửi) · ERROR lỗi/bị từ chối · OUT_OF_SCOPE mọi lượt đều bị bỏ (không có dòng hợp lệ) · BEFORE_CONNECTION nhóm phát sinh trước lúc kết nối · DISCONNECTED chi nhánh đã ngắt kết nối, lượt chưa xong sẽ không gửi',
  })
  status: string;
  @ApiProperty({ description: 'Số lượt đã gửi thành công' }) sent: number;
  @ApiProperty({ description: 'Số lượt phải gửi (không tính lượt bị bỏ). OUT_OF_SCOPE → 0' }) total: number;
}

export class LedgerDocumentRow {
  @ApiProperty({ description: 'Khoá nhóm duy nhất (dùng làm key React)' }) key: string;
  @ApiProperty({ description: 'Thời điểm nhóm: bút toán sớm nhất (kiểm kho khớp hoàn toàn: lúc xác nhận phiếu)' })
  at: string;
  @ApiProperty({ enum: Object.values(StockLedgerType) }) type: StockLedgerType;
  @ApiProperty({ example: 'Nhập hàng' }) typeLabel: string;
  @ApiProperty({ type: LedgerDocumentRef }) document: LedgerDocumentRef;
  @ApiProperty({ type: BranchRef }) branch: BranchRef;
  @ApiProperty({
    description:
      'Số mặt hàng khác nhau (kiểm kho: mọi dòng phiếu, kể cả dòng khớp — chỉ khi không lọc hàng/ngày; có lọc thì chỉ đếm phần trong phạm vi lọc)',
  })
  itemCount: number;
  @ApiProperty({ description: 'Tổng số lượng CÓ DẤU (đơn vị gốc). Kiểm kho khớp hoàn toàn = 0' }) totalQuantity: number;
  @ApiPropertyOptional({
    nullable: true,
    description:
      'Σ SL × giá vốn (đồng). null khi BẤT KỲ bút toán nào của nhóm thiếu giá vốn, nhóm kiểm kho khớp hoàn toàn (dòng ảo), hoặc người xem không được thấy giá vốn',
  })
  totalValue: number | null;
  @ApiPropertyOptional({ type: UserRef, nullable: true }) createdBy: UserRef | null;
  @ApiPropertyOptional({
    type: LedgerDqgState,
    nullable: true,
    description: 'Trạng thái liên thông hiện tại; null = chi nhánh chưa liên thông hoặc chưa có lượt gửi nào',
  })
  dqg: LedgerDqgState | null;
}

export class LedgerDocumentPage {
  @ApiProperty({ type: [LedgerDocumentRow] }) items: LedgerDocumentRow[];
  @ApiPropertyOptional({ nullable: true, description: 'Gửi lại nguyên văn để "Xem thêm"; null = hết' })
  nextCursor: string | null;
}

class LedgerLineProduct {
  @ApiProperty() id: string;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiProperty({ example: 'DRUG', description: 'DRUG hoặc GOODS' }) type: string;
}

class LedgerLineBatch {
  @ApiProperty() id: string;
  @ApiProperty() batchNumber: string;
  @ApiProperty({ example: '2027-06-30' }) expiryDate: string;
}

export class LedgerDqgLine {
  @ApiProperty({ description: 'true = dòng này được gửi lên CSDL Dược' }) sent: boolean;
  @ApiPropertyOptional({
    nullable: true,
    enum: [
      'NOT_DRUG',
      'NOT_DQG',
      'NO_LOT',
      'CODE_TOO_LONG',
      'NO_PACKAGING',
      'MISSING_UNIT_CODE',
      'UNIT_NOT_IN_PACKAGING',
      'BEFORE_CONNECTION',
      'NET_ZERO',
      'MISSING_COUNT_DATA',
      'NOT_IN_SENT_PAYLOAD',
    ],
  })
  reason: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'Hàng hoá, không phải thuốc' }) reasonText: string | null;
  @ApiProperty({
    enum: ['SENT', 'SKIPPED', 'CURRENT'],
    description:
      'SENT = theo phiếu đã gửi (có payload, dữ liệu lúc gửi) · SKIPPED = lượt gửi bị bỏ qua (phiếu không có dòng hợp lệ để gửi) · CURRENT = theo dữ liệu hiện tại (chưa gửi)',
  })
  basis: string;
  @ApiPropertyOptional({
    nullable: true,
    enum: ['SENT', 'SENDING', 'PENDING', 'ERROR', 'DISCONNECTED'],
    description:
      'Trạng thái của CHÍNH lượt gửi (slot) chứa dòng — phiếu nhiều slot (chuyển kho, xuất dùng nội bộ) có thể slot này đã gửi, slot kia lỗi dù `document.dqg` là ERROR. COMPLETED→SENT · SENDING/ACCEPTED→SENDING · PENDING hoặc chứng từ đổi→PENDING · REJECTED/ERROR/FAILED→ERROR · chi nhánh đã ngắt kết nối mà lượt chưa xong→DISCONNECTED. Chưa có lượt gửi và dòng sẽ được gửi→PENDING. null = dòng không được gửi hoặc lượt SKIPPED',
  })
  slotStatus: string | null;
}

export class LedgerDetailLine {
  @ApiProperty({ description: 'Id bút toán (hoặc id dòng phiếu với dòng kiểm kho khớp)' }) id: string;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Thời điểm bút toán; null = dòng kiểm kho khớp (không có bút toán)',
  })
  at: string | null;
  @ApiProperty({ type: LedgerLineProduct }) product: LedgerLineProduct;
  @ApiProperty({ type: LedgerLineBatch }) batch: LedgerLineBatch;
  @ApiProperty({ description: 'Số lượng CÓ DẤU (đơn vị gốc); dòng kiểm kho khớp = 0' }) quantity: number;
  @ApiProperty({ description: 'Tồn lô sau bút toán (dòng khớp: tồn hệ thống)' }) balanceAfter: number;
  @ApiPropertyOptional({ nullable: true, description: 'Giá vốn/đv gốc; null nếu không có hoặc không được xem' })
  unitCost: number | null;
  @ApiPropertyOptional({ nullable: true, description: 'Chỉ phiếu kiểm kho: tồn hệ thống' }) systemQuantity:
    number | null;
  @ApiPropertyOptional({ nullable: true, description: 'Chỉ phiếu kiểm kho: tồn thực đếm' }) actualQuantity:
    number | null;
  @ApiProperty({
    description:
      'Bút toán đảo do huỷ chứng từ (huỷ phiếu nhập: IMPORT âm; huỷ hoá đơn: RETURN_IN; huỷ chuyển kho đang đi đường: TRANSFER_IN hoàn về chi nhánh gửi; huỷ phiếu điều chỉnh đã xác nhận). FE có thể làm mờ/gắn nhãn "đảo"',
  })
  isReversal: boolean;
  @ApiPropertyOptional({
    type: LedgerDqgLine,
    nullable: true,
    description: 'null khi chi nhánh chưa kết nối CSDL Dược',
  })
  dqgLine: LedgerDqgLine | null;
}

export class LedgerDocumentDetail {
  @ApiProperty({ type: LedgerDocumentRow }) document: LedgerDocumentRow;
  @ApiProperty({ type: [LedgerDetailLine] }) lines: LedgerDetailLine[];
}
