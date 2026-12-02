import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { AuthzModule } from '../../feature-auth/authz/authz.module';
import { PermissionModule } from '../../feature-auth/permission/permission.module';
import { CustomerModule } from '../customer/customer.module';
import { HealthRecordController } from './health-record.controller';
import { HealthRecordService } from './health-record.service';
import { HealthRecordRepository } from './repositories/health-record.repository';

/**
 * Bệnh sử theo khách. Cần `CustomerModule` để dùng `CustomerRepository` (kiểm khách trong phạm vi, chi nhánh tồn tại).
 * Task 2.3 (đơn POS) dùng thẳng các hàm `recordConsentIfNeeded`, `insertHealthRecord`, `assertCanViewHealth` trong
 * transaction của đơn, không cần inject module này.
 */
@Module({
  imports: [AuditLogModule, PermissionModule, AuthzModule, CustomerModule],
  controllers: [HealthRecordController],
  providers: [HealthRecordService, HealthRecordRepository],
  exports: [HealthRecordService, HealthRecordRepository],
})
export class HealthRecordModule {}
