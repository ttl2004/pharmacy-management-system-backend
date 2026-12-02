import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { AuthzModule } from '../../feature-auth/authz/authz.module';
import { PermissionModule } from '../../feature-auth/permission/permission.module';
import { CustomerGroupController } from './customer-group.controller';
import { CustomerGroupRepository } from './customer-group.repository';
import { CustomerGroupService } from './customer-group.service';

@Module({
  imports: [AuditLogModule, PermissionModule, AuthzModule],
  controllers: [CustomerGroupController],
  providers: [CustomerGroupService, CustomerGroupRepository],
})
export class CustomerGroupModule {}
