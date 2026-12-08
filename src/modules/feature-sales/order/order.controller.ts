import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import {
  CancelOrderRequest,
  CreatePosOrderRequest,
  OrderQuery,
  PayOrderRequest,
  PosProductQuery,
  PreviewAllocationRequest,
  ReplaceOrderItemsRequest,
  VoidPaidOrderRequest,
} from './dtos/order.request';
import { SaveOrderGuidanceRequest } from './dtos/order-guidance.request';
import { AttachOrderCustomerRequest } from './dtos/order-health.request';
import { OrderGuidanceService } from './guidance/order-guidance.service';
import { OrderCustomerService } from './order-customer.service';
import { OrderVoidAndPreviewService } from './order-void-and-preview.service';
import { OrderService } from './order.service';
import { PosProductService } from './pos-product.service';

@Controller('order')
@ApiTags('Order')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({
  status: 400,
  description:
    '1600 không tồn tại · 1601 mã giao dịch trùng · 1602 SĐT thuộc nhân viên/tài khoản khoá, chi nhánh không hợp lệ · 1700 thiếu hàng · ' +
    '1701 sai trạng thái · 1704 lô đã giữ bị khoá/hết hạn · 1706 chi nhánh ngừng · 1801 sản phẩm ngừng bán · 1902 chưa đồng ý lưu thông tin sức khỏe',
})
@ApiResponse({ status: 403, description: '1500 thiếu quyền · 1506 ngoài phạm vi chi nhánh' })
@UseGuards(AuthzGuard, PermissionGuard)
export class OrderController {
  constructor(
    private readonly orderService: OrderService,
    private readonly posProductService: PosProductService,
    private readonly afterSale: OrderVoidAndPreviewService,
    private readonly orderCustomer: OrderCustomerService,
    private readonly guidance: OrderGuidanceService,
  ) {}

  @RequirePermissions('order:read')
  @Get()
  @ApiOperation({
    description:
      'Đơn hàng. PM/SS chỉ thấy chi nhánh mình; tìm theo mã đơn hoặc SĐT khách. Đơn tại quầy đang PENDING: người không có `order:handle-others` chỉ thấy đơn chờ do chính mình lập (hoá đơn đã thu/huỷ không bị giới hạn).',
  })
  list(@Query() query: OrderQuery, @CurrentActor() actor: RequestActor) {
    return this.orderService.list(query, actor);
  }

  // Khai trước `:id` để đường tĩnh không bị hiểu là id đơn.
  @RequirePermissions('order:create')
  @Get('pos-products')
  @ApiOperation({
    description:
      'Tra hàng cho màn bán tại quầy: `barcode` (quét mã — trả đúng đơn vị vừa quét ở `matchedUnitId`), `search` (gõ tên/mã), ' +
      '`categoryId` (lưới sản phẩm). Kèm lượng bán được tại chi nhánh theo từng đơn vị.',
  })
  posProducts(@Query() query: PosProductQuery, @CurrentActor() actor: RequestActor) {
    return this.posProductService.search(query, actor);
  }

  @RequirePermissions('order:create')
  @Post('preview-allocation')
  @ApiOperation({
    description: 'Xem trước lô FEFO cho giỏ (không giữ hàng): từng dòng → lô dự kiến, lượng bán được, lượng thiếu.',
  })
  previewAllocation(@Body() dto: PreviewAllocationRequest, @CurrentActor() actor: RequestActor) {
    return this.afterSale.preview(dto, actor);
  }

  @RequirePermissions('order:read')
  @Get(':id')
  @ApiOperation({
    description:
      'Chi tiết đơn: dòng, lô đã giữ/đã trừ kèm giá vốn, thanh toán (kèm người thu `createdByUser`), người lập `staff`, người huỷ `cancelledByUser` (chỉ khi CANCELLED, ngược lại null).',
  })
  detail(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.orderService.getDetail(id, actor);
  }

  @RequirePermissions('order:read')
  @Get(':id/guidance')
  @ApiOperation({
    description:
      'PHA-101: hướng dẫn dùng thuốc in kèm QR trên hoá đơn. Trả bản nhân viên đã duyệt (`reviewed: true`) hoặc nháp dựng ' +
      'mới từ dữ liệu thuốc (không lưu). Chỉ đơn đã thu tiền (COMPLETED), sai trạng thái -> 1701.',
  })
  guidanceOf(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.guidance.getForOrder(id, actor);
  }

  @RequirePermissions('order:pay')
  @Put(':id/guidance')
  @ApiOperation({
    description:
      'PHA-101: lưu bản hướng dẫn đã duyệt và bật/tắt QR. Lần bật QR đầu tiên sinh `publicToken` (UUID), các lần sau giữ ' +
      'nguyên token. Trả `{ publicToken, qrEnabled }`; `qrEnabled=false` thì link cũ trả lỗi không tồn tại.',
  })
  saveGuidance(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SaveOrderGuidanceRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.guidance.save(id, dto, actor);
  }

  @RequirePermissions('order:create')
  @Post('pos')
  @ApiOperation({ description: 'Lập đơn tại quầy (PENDING) — giữ hàng FEFO ngay, chưa trừ kho.' })
  createPos(@Body() dto: CreatePosOrderRequest, @CurrentActor() actor: RequestActor) {
    return this.orderService.createPos(dto, actor);
  }

  @RequirePermissions('order:create')
  @Put(':id/items')
  @ApiOperation({
    description:
      'Thay toàn bộ dòng của đơn tại quầy đang PENDING — chọn lô lại. Đơn của nhân viên khác cần `order:handle-others` (không đủ quyền → 1500).',
  })
  replaceItems(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReplaceOrderItemsRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.orderService.replacePosItems(id, dto, actor);
  }

  @RequirePermissions('order:create')
  @Patch(':id/customer')
  @ApiOperation({
    description:
      'Gắn SĐT cho đơn khách lẻ (mọi trạng thái, kể cả đã huỷ). Tìm hoặc tạo khách theo SĐT, chuyển bệnh sử khai kèm đơn về khách, ' +
      'gắn khách vào chi nhánh của đơn. Đơn đã có khách -> 409 (1904). Trả `{ orderId, customer: { id, code, name, phone }, movedHealthRecords }`.',
  })
  attachCustomer(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AttachOrderCustomerRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.orderCustomer.attach(id, dto, actor);
  }

  @RequirePermissions('order:pay')
  @Post(':id/pay')
  @ApiOperation({
    description:
      'Thu tiền một lần đủ tổng (tiền mặt/chuyển khoản) — trừ kho, đơn COMPLETED. Đơn chờ của nhân viên khác cần `order:handle-others` (không đủ quyền → 1500).',
  })
  pay(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: PayOrderRequest, @CurrentActor() actor: RequestActor) {
    return this.orderService.payPos(id, dto, actor);
  }

  @RequirePermissions('order:cancel')
  @Post(':id/cancel')
  @ApiOperation({
    description:
      'Huỷ đơn tại quầy đang PENDING — nhả hàng đang giữ. Đơn của nhân viên khác cần `order:handle-others` (không đủ quyền → 1500).',
  })
  cancel(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CancelOrderRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.orderService.cancel(id, dto, actor);
  }

  @RequirePermissions('order:void')
  @Post(':id/void')
  @ApiOperation({
    description:
      'Huỷ hoá đơn tại quầy ĐÃ THU (COMPLETED): bắt buộc lý do + hình thức hoàn (refundMethod) + số tiền hoàn refundAmount PHẢI BẰNG ĐÚNG tổng hoá đơn (hoàn toàn bộ, lệch → 1002; đơn 0đ không gửi refundAmount); ghi dòng payments REFUND, hàng về đúng lô đã bán (RETURN_IN). Quá 7 ngày (7×24 giờ) kể từ lúc thu tiền chỉ vai trò toàn chuỗi (ADMIN/SUPER_ADMIN) huỷ được, vai trò theo chi nhánh nhận lỗi PERMISSION_DENIED.',
  })
  voidPaid(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: VoidPaidOrderRequest,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.afterSale.voidPaid(id, dto, actor);
  }
}
