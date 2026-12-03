import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import {
  ExpirySummaryQuery,
  LowStockQuery,
  MovementSummaryQuery,
  NearExpiryQuery,
  StockBatchQuery,
  StockMovementQuery,
  StockProductQuery,
} from './dtos/stock.query';
import { StockQueryService } from './stock-query.service';
import { StockLedgerDocumentsService } from './ledger/stock-ledger-documents.service';
import { StockLedgerDocumentDetailQuery, StockLedgerDocumentsQuery } from './dtos/stock-ledger-documents.query';
import { LedgerDocumentDetail, LedgerDocumentPage } from './dtos/stock-ledger-documents.response';
import { BranchProductListService } from './branch-product-list.service';
import { BranchProductSearchService } from './branch-product-search.service';
import {
  BRANCH_PRODUCT_RESOLVE_EXAMPLE,
  BRANCH_PRODUCT_SEARCH_EXAMPLE,
  BranchProductSearchQuery,
  ResolveBranchProductsBody,
} from './dtos/branch-product-search.dto';
import { BranchProductListQuery } from './dtos/branch-product-list.query';
import { BRANCH_PRODUCT_CHAIN_EXAMPLE, BRANCH_PRODUCT_LIST_EXAMPLE } from './dtos/branch-product-list.response';

@Controller('stock')
@ApiTags('Stock')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({ status: 403, description: '1500 thiếu quyền · 1506 lọc chi nhánh ngoài phạm vi' })
@UseGuards(AuthzGuard, PermissionGuard)
@RequirePermissions('stock:read')
export class StockController {
  constructor(
    private readonly stockQueryService: StockQueryService,
    private readonly branchProductList: BranchProductListService,
    private readonly branchProductSearch: BranchProductSearchService,
    private readonly ledgerDocuments: StockLedgerDocumentsService,
  ) {}

  @Get('branch-products')
  @RequirePermissions('stock:read', 'product:read')
  @ApiOperation({
    summary: 'Hàng hoá chi nhánh (lọc/sắp xếp/phân trang ở BE)',
    description: [
      'Chỉ hàng ĐÃ TỪNG CÓ LÔ (lô chưa xoá) trong phạm vi, kể cả tồn 0. Mỗi dòng = trường sản phẩm (như `GET /product`',
      'với bộ lọc mới: đơn vị bán, vị trí, thuốc liên kết…) + `qtyOnHand`, `sellable`, `avgCost`, `lastPurchaseCost`,',
      '`soldLast30Days`, `stockoutDate`, `nearestExpiry`, `minStock`, `maxStock`, `branches`.',
      '',
      '- **Chi nhánh** (gửi `branchId`, hoặc PM/nhân viên): số liệu của chi nhánh; `branches` = null.',
      '- **Toàn chuỗi** (ADMIN/SUPER_ADMIN không gửi `branchId`): mỗi hàng một dòng, tồn cộng cả chuỗi, giá vốn bình quân',
      '  gia quyền theo tồn AVAILABLE cả chuỗi, giá nhập cuối = phiếu CONFIRMED mới nhất cả chuỗi; `minStock`/`maxStock` = null;',
      '  `branches` = từng chi nhánh có lô (xếp theo mã chi nhánh).',
      '',
      'Giá vốn = bình quân giá nhập lô AVAILABLE còn tồn; giá nhập cuối = (đơn giá − giảm giá)/hệ số của dòng phiếu nhập',
      'CONFIRMED mới nhất — CÙNG định nghĩa với Thiết lập giá, theo đơn vị gốc, làm tròn đồng. Không được xem giá vốn',
      '(thiếu goods-receipt:create và price-book:update) → hai giá = null, sắp xếp theo hai cột đó bị bỏ qua.',
      'Dự kiến hết hàng = hôm nay + floor(tồn × 30 / lượng bán ròng 30 ngày gần nhất); null khi tồn ≤ 0 hoặc không bán.',
      '`summary.totalQtyOnHand` = tổng tồn của TOÀN BỘ kết quả lọc (không chỉ trang).',
    ].join('\n'),
  })
  @ApiOkResponse({
    description: 'Trang hàng hoá chi nhánh. Ví dụ ở chế độ chi nhánh; chế độ toàn chuỗi xem `x-chain-example`.',
    schema: { example: BRANCH_PRODUCT_LIST_EXAMPLE, 'x-chain-example': BRANCH_PRODUCT_CHAIN_EXAMPLE } as object,
  })
  @ApiResponse({ status: 400, description: '1002/400 tham số không hợp lệ (enum, uuid, ngày YYYY-MM-DD, page/limit)' })
  branchProducts(@Query() query: BranchProductListQuery, @CurrentActor() actor: RequestActor) {
    return this.branchProductList.list(query, actor);
  }

  @Get('branch-products/search')
  @RequirePermissions('stock:read', 'product:read')
  @ApiOperation({
    summary: 'Tìm hàng cho ô gợi ý ở màn soạn phiếu kho (lọc theo chi nhánh ở BE)',
    description: [
      'Khớp `q` với mã hàng, tên (không phân biệt hoa thường/dấu), mã vạch (hàng và đơn vị bán), số đăng ký; chỉ hàng ĐANG KINH DOANH.',
      'Mã/mã vạch trùng khít xếp trước, rồi mã bắt đầu bằng `q`, rồi tên bắt đầu bằng `q`, rồi theo tên.',
      '',
      '`scope`: `chain` = cả danh mục (Nhập hàng) · `branch-known` = hàng đã có lô ở chi nhánh, kể cả tồn 0 (Kiểm kho) ·',
      '`branch-in-stock` = hàng còn lô tồn > 0 ở chi nhánh, mọi trạng thái lô (Xuất huỷ, Xuất dùng nội bộ, Trả hàng NCC).',
      'Mỗi hàng: `qtyOnHand`/`hasLot` của chi nhánh (cả chuỗi khi ADMIN không gửi `branchId`), `lastPurchaseCost`/`avgCost`',
      '(đơn vị gốc; null nếu không được xem giá vốn), `unit` = đơn vị gốc, `image` = ảnh đầu. `hasMore` = còn kết quả sau `limit`.',
    ].join('\n'),
  })
  @ApiOkResponse({ schema: { example: BRANCH_PRODUCT_SEARCH_EXAMPLE } as object })
  @ApiResponse({ status: 400, description: '1002 tham số không hợp lệ (scope, uuid, limit)' })
  searchBranchProducts(@Query() query: BranchProductSearchQuery, @CurrentActor() actor: RequestActor) {
    return this.branchProductSearch.search(query, actor);
  }

  @Post('branch-products/resolve')
  @HttpCode(200)
  @RequirePermissions('stock:read', 'product:read')
  @ApiOperation({
    summary: 'Tra nhiều mã hàng cùng lúc cho nhập Excel phiếu kho',
    description: [
      'Mỗi mã (đã cắt khoảng trắng, bỏ trống, bỏ trùng không phân biệt hoa thường) khớp MÃ HÀNG trước, không thấy thì MÃ VẠCH.',
      '`status`: `found` hợp lệ theo `scope` · `not_found` không có hàng · `inactive` hàng ngừng kinh doanh ·',
      '`not_in_branch` hàng có ở chuỗi nhưng chi nhánh chưa từng có lô (scope `branch-*`) ·',
      '`out_of_stock` đã có lô nhưng tồn 0 (chỉ scope `branch-in-stock`). `chain` chỉ cho `found`/`not_found`/`inactive`.',
      '`drug` có với mọi status trừ `not_found` (để FE quyết định thêm dòng ngoại lệ). `matchedBy` null khi `not_found`.',
      'Tối đa 2000 mã khác nhau; vượt → 400 (1002).',
    ].join('\n'),
  })
  @ApiOkResponse({ schema: { example: BRANCH_PRODUCT_RESOLVE_EXAMPLE } as object })
  @ApiResponse({ status: 400, description: '1002 body không hợp lệ hoặc vượt 2000 mã' })
  resolveBranchProducts(@Body() body: ResolveBranchProductsBody, @CurrentActor() actor: RequestActor) {
    return this.branchProductSearch.resolve(body, actor);
  }

  @Get('batches')
  @ApiOperation({ description: 'Tồn theo lô, sắp theo hạn dùng gần nhất trước (FEFO). Mặc định chỉ lô còn hàng.' })
  batches(@Query() query: StockBatchQuery, @CurrentActor() actor: RequestActor) {
    return this.stockQueryService.listBatches(query, actor);
  }

  @Get('batches/:id')
  @ApiOperation({ description: 'Chi tiết một lô. Lô chi nhánh khác → 1600.' })
  batch(@Param('id', new ParseUUIDPipe()) id: string, @CurrentActor() actor: RequestActor) {
    return this.stockQueryService.getBatch(id, actor);
  }

  @Get('products')
  @ApiOperation({ description: 'Tồn gộp theo sản phẩm tại từng chi nhánh, kèm ngưỡng và cờ isLow.' })
  products(@Query() query: StockProductQuery, @CurrentActor() actor: RequestActor) {
    return this.stockQueryService.listProducts(query, actor);
  }

  @Get('movements')
  @ApiOperation({
    description:
      'Sổ kho, mới nhất trước. Phân trang bằng cursor (gửi lại nextCursor). Mỗi dòng có balanceAfter (tồn của riêng lô sau bút toán) và productBalanceAfter (tồn thuốc của chi nhánh, cộng mọi lô, ngay sau bút toán — tính cùng ảnh chụp dữ liệu với trang, kể cả khi lọc theo lô/loại/chứng từ).',
  })
  movements(@Query() query: StockMovementQuery, @CurrentActor() actor: RequestActor) {
    return this.stockQueryService.listMovements(query, actor);
  }

  @Get('movements/documents')
  @ApiOperation({
    summary: 'Sổ kho gom theo phiếu (mỗi phiếu một dòng, "Xem thêm" bằng cursor)',
    description: [
      'Mỗi dòng = một nhóm `(chi nhánh, loại chứng từ, mã chứng từ, loại hiển thị)`: bán và khách trả cùng mã đơn là 2 dòng.',
      'Mới nhất trước theo (thời điểm nhóm = bút toán sớm nhất, khoá nhóm). Phân trang con trỏ: gửi lại nguyên văn `nextCursor`;',
      '`limit` mặc định 20, tối đa 50; không đếm tổng.',
      '',
      '**Loại hiển thị** `type`: IMPORT, SALE, TRANSFER_OUT, TRANSFER_IN, STOCK_TAKE (Kiểm kho), INTERNAL_USE (Xuất dùng nội bộ),',
      'DISPOSE, RETURN_IN, RETURN_OUT. Bộ lọc `type` nhận thêm `ADJUST` (cũ) = STOCK_TAKE + INTERNAL_USE.',
      '',
      '**Kiểm kho khớp hoàn toàn** (không có bút toán) vẫn hiện như một nhóm STOCK_TAKE với `totalQuantity` 0 tại lúc xác nhận phiếu',
      '(dòng ảo, không ghi vào `stock_movements`); tôn trọng mọi bộ lọc.',
      '',
      '`totalValue` = Σ SL × giá vốn; null khi BẤT KỲ bút toán nào của nhóm thiếu giá vốn (không cộng thiếu), nhóm kiểm kho khớp hoàn toàn,',
      'hoặc người xem không được thấy giá vốn (như `GET /stock/movements`).',
      '',
      '**Phạm vi lọc**: khi có lọc ngày/`productId`, `at` và số liệu nhóm (số hàng, tổng SL, giá trị) chỉ tính phần bút toán trong phạm vi lọc;',
      '`GET .../detail` luôn trả toàn bộ nhóm. Lọc `productId` + kiểm kho: phiếu kiểm có dòng khớp của hàng đó vẫn hiện (dòng ảo).',
      '',
      '`dqg` = trạng thái liên thông hiện tại, gộp các lượt gửi của phiếu: ERROR > SENDING > PENDING > SENT; OUT_OF_SCOPE khi mọi lượt bị bỏ;',
      'BEFORE_CONNECTION = nhóm phát sinh trước lúc chi nhánh kết nối; DISCONNECTED = chi nhánh đã ngắt kết nối và lượt chưa xong sẽ không gửi;',
      'PENDING cũng áp cho phiếu mới chưa có lượt gửi (bộ quét chờ ~1 phút); null khi chi nhánh chưa từng kết nối.',
      'Lọc theo một hàng để xem thẻ kho từng dòng → dùng `GET /stock/movements`.',
    ].join('\n'),
  })
  @ApiOkResponse({ type: LedgerDocumentPage })
  @ApiResponse({ status: 400, description: '1002 tham số / cursor không hợp lệ' })
  movementDocuments(@Query() query: StockLedgerDocumentsQuery, @CurrentActor() actor: RequestActor) {
    return this.ledgerDocuments.list(query, actor);
  }

  @Get('movements/documents/detail')
  @ApiOperation({
    summary: 'Chi tiết một phiếu trong sổ kho',
    description: [
      'Các dòng của nhóm: hàng, lô, SL có dấu, tồn lô sau, giá vốn (theo quyền), và `dqgLine` = dòng có được gửi CSDL Dược không',
      '(null khi chi nhánh chưa kết nối). Lý do `dqgLine.reason`: NOT_DRUG, NOT_DQG, NO_LOT, CODE_TOO_LONG, NO_PACKAGING,',
      'MISSING_UNIT_CODE, UNIT_NOT_IN_PACKAGING (7 lý do của bộ dựng phiếu) + BEFORE_CONNECTION, NET_ZERO.',
      '',
      'Phiếu kiểm kho (`group=STOCK_TAKE`) liệt kê ĐỦ mọi dòng phiếu: dòng lệch từ bút toán, dòng khớp từ dòng phiếu',
      '(`quantity` 0, `balanceAfter` = tồn hệ thống); mọi dòng có `systemQuantity`/`actualQuantity`.',
      '`dqgLine.basis`: SENT = theo phiếu ĐÃ GỬI có payload (dòng có trong payload hay không); SKIPPED = lượt gửi bị bỏ qua (phiếu không có dòng hợp lệ để gửi); CURRENT = tính theo dữ liệu hiện tại (chưa gửi).',
      'Chi nhánh đã ngắt kết nối: dòng chưa có phiếu đã gửi → `dqgLine` null. Số lượng ròng gửi CSDL Dược tính theo slot của bộ dựng phiếu',
      '(vd chuyển kho huỷ gộp bút toán đi + hoàn của chi nhánh gửi).',
      'Mỗi dòng có `isReversal` = bút toán đảo do huỷ chứng từ; `document.cancelled/cancelledAt` = trạng thái huỷ của chứng từ gốc.',
      'Chi nhánh ngoài phạm vi → 1506; không có nhóm → 1600.',
    ].join('\n'),
  })
  @ApiOkResponse({ type: LedgerDocumentDetail })
  @ApiResponse({
    status: 400,
    description: '1600 không có nhóm sổ kho này (lỗi nghiệp vụ trả HTTP 400, mã trong body)',
  })
  movementDocumentDetail(@Query() query: StockLedgerDocumentDetailQuery, @CurrentActor() actor: RequestActor) {
    return this.ledgerDocuments.detail(query, actor);
  }

  @Get('reports/low-stock')
  @ApiOperation({ description: 'Sản phẩm dưới ngưỡng tại một chi nhánh, thiếu nhiều nhất trước.' })
  lowStock(@Query() query: LowStockQuery, @CurrentActor() actor: RequestActor) {
    return this.stockQueryService.lowStock(query, actor);
  }

  @Get('reports/near-expiry')
  @ApiOperation({ description: 'Lô còn hàng hết hạn trong N ngày tới (gồm cả lô đã hết hạn).' })
  nearExpiry(@Query() query: NearExpiryQuery, @CurrentActor() actor: RequestActor) {
    return this.stockQueryService.nearExpiry(query, actor);
  }

  @Get('reports/expiry-summary')
  @ApiOperation({
    description:
      'Số lô còn tồn đã hết hạn / cận hạn (còn 1..days ngày), tổng và từng chi nhánh (byBranch, chỉ chi nhánh có lô). ADMIN bỏ trống branchId = toàn chuỗi.',
  })
  @ApiOkResponse({
    schema: {
      example: {
        days: 30,
        expired: 3,
        expiring: 5,
        byBranch: [{ branchId: 'uuid', branchCode: 'CN001', branchName: 'Chi nhánh 1', expired: 3, expiring: 5 }],
      },
    },
  })
  expirySummary(@Query() query: ExpirySummaryQuery, @CurrentActor() actor: RequestActor) {
    return this.stockQueryService.expirySummary(query, actor);
  }

  @Get('reports/movement-summary')
  @ApiOperation({
    description:
      'Nhập–xuất–tồn theo kỳ (ngày giờ VN), tối đa 366 ngày. rows = theo sản phẩm; byBranch = tổng từng chi nhánh (tồn đầu/nhập/xuất/tồn cuối theo đơn vị gốc + giá trị, null nếu không xem được giá vốn). ADMIN bỏ trống branchId = toàn chuỗi; PM chỉ chi nhánh mình (khác → 1506).',
  })
  movementSummary(@Query() query: MovementSummaryQuery, @CurrentActor() actor: RequestActor) {
    return this.stockQueryService.movementSummary(query, actor);
  }
}
