import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { AuthzModule } from '../feature-auth/authz/authz.module';
import { PermissionModule } from '../feature-auth/permission/permission.module';
import { CsdlDuocModule } from 'src/providers/csdl-duoc/csdl-duoc.module';
import { AiSettingsService } from './ai-settings.service';
import { DqgSettingsService } from './dqg-settings.service';
import { OcrSettingsService } from './ocr-settings.service';
import { SupportLinksController } from './support-links.controller';
import { SupportLinksService } from './support-links.service';
import { SystemSettingController } from './system-setting.controller';

@Module({
  imports: [PermissionModule, AuthzModule, AuditLogModule, CsdlDuocModule],
  controllers: [SystemSettingController, SupportLinksController],
  providers: [OcrSettingsService, AiSettingsService, DqgSettingsService, SupportLinksService],
  exports: [OcrSettingsService, AiSettingsService],
})
export class SystemSettingModule {}
