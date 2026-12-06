import { Module } from '@nestjs/common';
import { AuthzModule } from '../../feature-auth/authz/authz.module';
import { PermissionModule } from '../../feature-auth/permission/permission.module';
import { InventoryCoreModule } from '../core/inventory-core.module';
import { StockQueryRepository } from './repositories/stock-query.repository';
import { BranchProductListRepository } from './repositories/branch-product-list.repository';
import { BranchProductListService } from './branch-product-list.service';
import { BranchProductSearchRepository } from './repositories/branch-product-search.repository';
import { BranchProductSearchService } from './branch-product-search.service';
import { StockController } from './stock.controller';
import { StockOpeningController } from './stock-opening.controller';
import { StockOpeningService } from './stock-opening.service';
import { StockQueryService } from './stock-query.service';
import { StockLedgerDocumentsRepository } from './ledger/stock-ledger-documents.repository';
import { StockLedgerDocumentsService } from './ledger/stock-ledger-documents.service';

@Module({
  imports: [PermissionModule, AuthzModule, InventoryCoreModule],
  controllers: [StockController, StockOpeningController],
  providers: [
    StockQueryService,
    StockQueryRepository,
    StockLedgerDocumentsService,
    StockLedgerDocumentsRepository,
    StockOpeningService,
    BranchProductListService,
    BranchProductListRepository,
    BranchProductSearchService,
    BranchProductSearchRepository,
  ],
  // Công cụ của trợ lý đọc tồn và tìm hàng qua đúng hai service này.
  exports: [StockQueryService, BranchProductSearchService],
})
export class StockModule {}
