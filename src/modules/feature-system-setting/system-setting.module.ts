import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { AuthzModule } from '../feature-auth/authz/authz.module';
import { PermissionModule } from '../feature-auth/permission/permission.module';
import { OcrSettingsService } from './ocr-settings.service';
import { SystemSettingController } from './system-setting.controller';

@Module({
  imports: [PermissionModule, AuthzModule, AuditLogModule],
  controllers: [SystemSettingController],
  providers: [OcrSettingsService],
})
export class SystemSettingModule {}
