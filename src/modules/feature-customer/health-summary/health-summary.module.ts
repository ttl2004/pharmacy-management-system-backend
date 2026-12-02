import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { AuthzModule } from '../../feature-auth/authz/authz.module';
import { PermissionModule } from '../../feature-auth/permission/permission.module';
import { SystemSettingModule } from '../../feature-system-setting/system-setting.module';
import { HealthSummaryController } from './health-summary.controller';
import { HealthSummaryService } from './health-summary.service';

/**
 * Tóm tắt sức khỏe khách bằng AI. Dùng `assertCanViewHealth` (hàm thuần, không cần inject module bệnh sử) và
 * `AiSettingsService` (export từ `SystemSettingModule`) để lấy cấu hình LLM.
 */
@Module({
  imports: [AuditLogModule, PermissionModule, AuthzModule, SystemSettingModule],
  controllers: [HealthSummaryController],
  providers: [HealthSummaryService],
})
export class HealthSummaryModule {}
