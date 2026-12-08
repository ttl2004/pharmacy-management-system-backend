import { DqgDocumentGuardModule } from 'src/providers/dqg-document-guard/dqg-document-guard.module';
import { Module } from '@nestjs/common';
import { AuthzModule } from '../../feature-auth/authz/authz.module';
import { PermissionModule } from '../../feature-auth/permission/permission.module';
import { CatalogModule } from '../../feature-catalog/catalog.module';
import { ReportModule } from '../../feature-report/report.module';
import { SafetyModule } from '../../feature-safety/safety.module';
import { SalesCoreModule } from '../core/sales-core.module';
import { OrderGuidanceDosageRepository } from './guidance/order-guidance-dosage.repository';
import { OrderGuidanceDraftBuilder } from './guidance/order-guidance-draft.builder';
import { OrderGuidancePublicController } from './guidance/order-guidance-public.controller';
import { OrderGuidanceRepository } from './guidance/order-guidance.repository';
import { OrderGuidanceService } from './guidance/order-guidance.service';
import { OrderExpiryJob } from './order-expiry.job';
import { OrderCustomerService } from './order-customer.service';
import { OrderVoidAndPreviewService } from './order-void-and-preview.service';
import { OrderController } from './order.controller';
import { OrderService } from './order.service';
import { PosProductService } from './pos-product.service';
import { OrderRepository } from './repositories/order.repository';
import { PosProductRepository } from './repositories/pos-product.repository';

@Module({
  imports: [
    DqgDocumentGuardModule,
    SalesCoreModule,
    PermissionModule,
    AuthzModule,
    CatalogModule,
    ReportModule,
    SafetyModule,
  ],
  controllers: [OrderController, OrderGuidancePublicController],
  providers: [
    OrderGuidanceService,
    OrderGuidanceRepository,
    OrderGuidanceDraftBuilder,
    OrderGuidanceDosageRepository,
    OrderService,
    OrderRepository,
    PosProductService,
    PosProductRepository,
    OrderExpiryJob,
    OrderVoidAndPreviewService,
    OrderCustomerService,
  ],
  // `feature-payment` thu tiền đơn tại quầy khi webhook ngân hàng khớp.
  exports: [OrderService],
})
export class OrderModule {}
