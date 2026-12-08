import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { AuthzModule } from '../feature-auth/authz/authz.module';
import { PermissionModule } from '../feature-auth/permission/permission.module';
import { StockModule } from '../feature-inventory/stock/stock.module';
import { SafetyModule } from '../feature-safety/safety.module';
import { AssistantChatContextService } from './assistant-chat-context.service';
import { AssistantCustomerAccessService } from './assistant-customer-access.service';
import { AssistantConversationController } from './assistant-conversation.controller';
import { AssistantDislikedService } from './assistant-disliked.service';
import { AssistantHistoryService } from './assistant-history.service';
import { AssistantStatsController } from './assistant-stats.controller';
import { AssistantStatsService } from './assistant-stats.service';
import { AssistantController } from './assistant.controller';
import { RagServiceClient } from './rag-service.client';
import { AssistantToolTicketService } from './tools/assistant-tool-ticket.service';
import { AssistantToolGuard } from './tools/assistant-tool.guard';
import { AssistantToolsController } from './tools/assistant-tools.controller';
import { AssistantToolsService } from './tools/assistant-tools.service';
import { CustomerHealthProfileService } from './tools/customer-health/customer-health-profile.service';

// ThrottlerModule là module @Global, đã forRoot trong AuthzModule - UserThrottlerGuard dùng lại cấu hình đó.
@Module({
  imports: [AuditLogModule, AuthzModule, PermissionModule, StockModule, SafetyModule],
  controllers: [AssistantController, AssistantConversationController, AssistantStatsController, AssistantToolsController],
  providers: [
    RagServiceClient,
    AssistantHistoryService,
    AssistantStatsService,
    AssistantDislikedService,
    AssistantChatContextService,
    AssistantCustomerAccessService,
    AssistantToolTicketService,
    AssistantToolGuard,
    AssistantToolsService,
    CustomerHealthProfileService,
  ],
})
export class AssistantModule {}
