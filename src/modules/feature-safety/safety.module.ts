import { Module } from '@nestjs/common';
import { AuthzModule } from '../feature-auth/authz/authz.module';
import { PermissionModule } from '../feature-auth/permission/permission.module';
import { InteractionCatalogController } from './interaction-catalog/interaction-catalog.controller';
import { InteractionCatalogRepository } from './interaction-catalog/interaction-catalog.repository';
import { InteractionCatalogService } from './interaction-catalog/interaction-catalog.service';
import { InteractionDrugPairsRepository } from './interaction-catalog/interaction-drug-pairs.repository';
import { InteractionDrugPairsService } from './interaction-catalog/interaction-drug-pairs.service';
import { InteractionApprovalService } from './interaction-approval.service';
import { InteractionKnowledgeRepository } from './interaction-knowledge.repository';
import { SafetyCheckService } from './safety-check.service';
import { SafetyController } from './safety.controller';
import { SaleSafetyGate } from './sale-safety.gate';

/**
 * Kiểm tra an toàn khi bán: tra tương tác thuốc (dữ liệu DDInter trong DB) và quản lý phiếu duyệt của dược sĩ.
 * Module bán hàng chỉ dùng `SaleSafetyGate`; công cụ của trợ lý dùng `SafetyCheckService`.
 */
@Module({
  imports: [AuthzModule, PermissionModule],
  controllers: [SafetyController, InteractionCatalogController],
  providers: [
    InteractionKnowledgeRepository,
    SafetyCheckService,
    InteractionApprovalService,
    SaleSafetyGate,
    InteractionCatalogRepository,
    InteractionCatalogService,
    InteractionDrugPairsRepository,
    InteractionDrugPairsService,
  ],
  exports: [SaleSafetyGate, SafetyCheckService],
})
export class SafetyModule {}
