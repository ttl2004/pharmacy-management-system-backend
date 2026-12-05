import { Module } from '@nestjs/common';
import { AuthzModule } from '../feature-auth/authz/authz.module';
import { PermissionModule } from '../feature-auth/permission/permission.module';
import { AssistantConversationController } from './assistant-conversation.controller';
import { AssistantDislikedService } from './assistant-disliked.service';
import { AssistantHistoryService } from './assistant-history.service';
import { AssistantStatsController } from './assistant-stats.controller';
import { AssistantStatsService } from './assistant-stats.service';
import { AssistantController } from './assistant.controller';
import { RagServiceClient } from './rag-service.client';

// ThrottlerModule là module @Global, đã forRoot trong AuthzModule - UserThrottlerGuard dùng lại cấu hình đó.
@Module({
  imports: [AuthzModule, PermissionModule],
  controllers: [AssistantController, AssistantConversationController, AssistantStatsController],
  providers: [RagServiceClient, AssistantHistoryService, AssistantStatsService, AssistantDislikedService],
})
export class AssistantModule {}
