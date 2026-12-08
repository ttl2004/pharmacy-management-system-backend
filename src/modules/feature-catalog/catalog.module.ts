import { Module } from '@nestjs/common';
import { createFileStorage } from 'src/common/storage/create-file-storage';
import { FileStorage } from 'src/common/storage/file-storage';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { CsdlDuocModule } from 'src/providers/csdl-duoc/csdl-duoc.module';
import { AuthzModule } from '../feature-auth/authz/authz.module';
import { PermissionModule } from '../feature-auth/permission/permission.module';
import { RagCorpusModule } from '../feature-assistant/corpus/rag-corpus.module';
import { SystemSettingModule } from '../feature-system-setting/system-setting.module';
import { CatalogTransactions } from './catalog-transactions';
import { CategoryController } from './category/category.controller';
import { CategoryService } from './category/category.service';
import { CategoryRepository } from './category/repositories/category.repository';
import { NationalCatalogSyncService } from './drug/national-catalog-sync.service';
import { DrugController } from './drug/drug.controller';
import { DrugService } from './drug/drug.service';
import { DrugSyncApplyService } from './drug/drug-sync-apply.service';
import { DrugSyncController } from './drug/drug-sync.controller';
import { DrugSyncRunService } from './drug/drug-sync-run.service';
import { DrugSyncRetentionService } from './drug/drug-sync-retention.service';
import { DrugSyncWorker } from './drug/drug-sync.worker';
import { ManualDrugCatalogService } from './drug/manual-drug-catalog.service';
import { DrugRepository } from './drug/repositories/drug.repository';
import { DrugConflictController } from './drug-conflict/drug-conflict.controller';
import { DrugConflictService } from './drug-conflict/drug-conflict.service';
import { DrugConflictRepository } from './drug-conflict/repositories/drug-conflict.repository';
import { DrugLeafletDraftService } from './drug-leaflet/drug-leaflet-draft.service';
import { DrugLeafletFollowUpService } from './drug-leaflet/drug-leaflet-follow-up.service';
import { DrugLeafletController } from './drug-leaflet/drug-leaflet.controller';
import { LeafletDraftDetailReader } from './drug-leaflet/leaflet-draft-detail.reader';
import { LeafletAttachService } from './drug-leaflet/leaflet-attach.service';
import { LeafletFieldJobService } from './drug-leaflet/leaflet-field-job.service';
import { LeafletVersionController } from './drug-leaflet/leaflet-version.controller';
import { LeafletVersionService } from './drug-leaflet/leaflet-version.service';
import { LeafletFileStore } from './drug-leaflet/leaflet-file-store';
import { LeafletReviewController } from './drug-leaflet/leaflet-review.controller';
import { LeafletReviewService } from './drug-leaflet/leaflet-review.service';
import { LeafletImportService } from './drug-leaflet/leaflet-import.service';
import { LeafletTextImportService } from './drug-leaflet/leaflet-text-import.service';
import { LeafletOcrSyncService } from './drug-leaflet/leaflet-ocr-sync.service';
import { DrugLeafletVersionRepository } from './drug-leaflet/repositories/drug-leaflet-version.repository';
import { ManualDrugWriter } from './drug-leaflet/manual-drug.writer';
import { OcrServiceClient } from './drug-leaflet/ocr-service.client';
import { OcrStatsController } from './drug-leaflet/ocr-stats.controller';
import { OcrStatsService } from './drug-leaflet/ocr-stats.service';
import { OcrUsageService } from './drug-leaflet/ocr-usage.service';
import { RegistrationDuplicateChecker } from './drug-leaflet/registration-duplicate.checker';
import { DrugLeafletDraftRepository } from './drug-leaflet/repositories/drug-leaflet-draft.repository';
import { LocationController } from './location/location.controller';
import { LocationService } from './location/location.service';
import { LocationRepository } from './location/repositories/location.repository';
import { RouteController } from './route/route.controller';
import { RouteService } from './route/route.service';
import { ManufacturerController } from './manufacturer/manufacturer.controller';
import { ManufacturerService } from './manufacturer/manufacturer.service';
import { ManufacturerRepository } from './manufacturer/repositories/manufacturer.repository';
import { UnitController } from './unit/unit.controller';
import { UnitService } from './unit/unit.service';
import { UnitRepository } from './unit/repositories/unit.repository';
import { ProductController } from './product/product.controller';
import { ProductImageController } from './product/product-image.controller';
import { ProductImageService } from './product/product-image.service';
import { ProductService } from './product/product.service';
import { ProductRepository } from './product/repositories/product.repository';
import { PriceBookController } from './price-book/price-book.controller';
import { PriceBookItemsService } from './price-book/price-book-items.service';
import { PriceBookRowsService } from './price-book/price-book-rows.service';
import { DqgMappingController } from './dqg-mapping/dqg-mapping.controller';
import { DqgMappingService } from './dqg-mapping/dqg-mapping.service';
import { NationalUnitController } from './national-unit/national-unit.controller';
import { NationalUnitService } from './national-unit/national-unit.service';
import { PriceBookService } from './price-book/price-book.service';
import { PriceBookRepository } from './price-book/repositories/price-book.repository';
import { PriceBookRowsRepository } from './price-book/repositories/price-book-rows.repository';

@Module({
  imports: [PermissionModule, AuthzModule, AuditLogModule, CsdlDuocModule, SystemSettingModule, RagCorpusModule],
  controllers: [
    CategoryController,
    ManufacturerController,
    UnitController,
    NationalUnitController,
    DqgMappingController,
    ProductController,
    ProductImageController,
    LocationController,
    RouteController,
    PriceBookController,
    DrugSyncController,
    // Trước `DrugController` để `drug/conflicts` không bị `drug/:id` bắt.
    DrugConflictController,
    DrugController,
    DrugLeafletController,
    LeafletReviewController,
    LeafletVersionController,
    OcrStatsController,
  ],
  providers: [
    CatalogTransactions,
    // Đọc env lúc khởi tạo, sau khi ConfigModule đã nạp .env.
    { provide: FileStorage, useFactory: () => createFileStorage(process.env) },
    ProductImageService,
    LocationService,
    LocationRepository,
    RouteService,
    CategoryService,
    CategoryRepository,
    ManufacturerService,
    ManufacturerRepository,
    UnitService,
    UnitRepository,
    ProductService,
    ProductRepository,
    PriceBookService,
    PriceBookItemsService,
    PriceBookRowsService,
    PriceBookRepository,
    PriceBookRowsRepository,
    DrugService,
    DrugRepository,
    DrugSyncRunService,
    DrugSyncRetentionService,
    DrugSyncApplyService,
    DrugSyncWorker,
    DrugConflictService,
    DrugConflictRepository,
    NationalCatalogSyncService,
    NationalUnitService,
    DqgMappingService,
    OcrServiceClient,
    OcrUsageService,
    OcrStatsService,
    DrugLeafletDraftRepository,
    DrugLeafletVersionRepository,
    LeafletFileStore,
    LeafletFieldJobService,
    LeafletOcrSyncService,
    LeafletDraftDetailReader,
    LeafletReviewService,
    LeafletAttachService,
    LeafletVersionService,
    DrugLeafletDraftService,
    LeafletImportService,
    LeafletTextImportService,
    RegistrationDuplicateChecker,
    ManualDrugWriter,
    DrugLeafletFollowUpService,
    ManualDrugCatalogService,
  ],
  // Repository được export để `StorefrontModule` dùng lại truy vấn đọc công khai, không viết lại.
  exports: [
    CategoryService,
    ManufacturerService,
    UnitService,
    ProductService,
    PriceBookService,
    CategoryRepository,
    ManufacturerRepository,
    ProductRepository,
  ],
})
export class CatalogModule {}
