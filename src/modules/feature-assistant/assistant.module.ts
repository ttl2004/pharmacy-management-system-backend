import { Module } from '@nestjs/common';
import { AuthzModule } from '../feature-auth/authz/authz.module';
import { AssistantConversationController } from './assistant-conversation.controller';
import { AssistantHistoryService } from './assistant-history.service';
import { AssistantController } from './assistant.controller';
import { RagServiceClient } from './rag-service.client';

// ThrottlerModule là module @Global, đã forRoot trong AuthzModule — UserThrottlerGuard dùng lại cấu hình đó.
@Module({
  imports: [AuthzModule],
  controllers: [AssistantController, AssistantConversationController],
  providers: [RagServiceClient, AssistantHistoryService],
})
export class AssistantModule {}
