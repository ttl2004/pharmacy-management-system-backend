import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { AuthzModule } from '../../feature-auth/authz/authz.module';
import { PermissionModule } from '../../feature-auth/permission/permission.module';
import { RagServiceClient } from '../rag-service.client';
import { CorpusExportTrigger } from './corpus-export-trigger.service';
import { RagCorpusExportService } from './rag-corpus-export.service';
import { RagCorpusStatusService } from './rag-corpus-status.service';
import { RagCorpusStorage } from './rag-corpus-storage';
import { RagCorpusController } from './rag-corpus.controller';

/** `RagServiceClient` không giữ trạng thái nên khai báo lại ở đây, tránh vòng import với `AssistantModule`. */
@Module({
  imports: [AuthzModule, PermissionModule, AuditLogModule],
  controllers: [RagCorpusController],
  providers: [RagCorpusStorage, RagCorpusExportService, CorpusExportTrigger, RagCorpusStatusService, RagServiceClient],
  exports: [CorpusExportTrigger],
})
export class RagCorpusModule {}
