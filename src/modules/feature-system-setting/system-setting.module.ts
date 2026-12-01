import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { AuthzModule } from '../feature-auth/authz/authz.module';
import { PermissionModule } from '../feature-auth/permission/permission.module';
import { CsdlDuocModule } from 'src/providers/csdl-duoc/csdl-duoc.module';
import { DqgSettingsService } from './dqg-settings.service';
import { OcrSettingsService } from './ocr-settings.service';
import { SupportQrController } from './support-qr.controller';
import { SupportQrService } from './support-qr.service';
import { SystemSettingController } from './system-setting.controller';

@Module({
  imports: [PermissionModule, AuthzModule, AuditLogModule, CsdlDuocModule],
  controllers: [SystemSettingController, SupportQrController],
  providers: [OcrSettingsService, DqgSettingsService, SupportQrService],
  exports: [OcrSettingsService],
})
export class SystemSettingModule {}
