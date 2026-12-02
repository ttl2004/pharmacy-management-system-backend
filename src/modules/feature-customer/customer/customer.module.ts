import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { AuthzModule } from '../../feature-auth/authz/authz.module';
import { PermissionModule } from '../../feature-auth/permission/permission.module';
import { CustomerBranchProfileService } from './customer-branch-profile.service';
import { CustomerController } from './customer.controller';
import { CustomerListService } from './customer-list.service';
import { CustomerService } from './customer.service';
import { CustomerListWithTotalsRepository } from './repositories/customer-list-with-totals.repository';
import { CustomerRepository } from './repositories/customer.repository';

@Module({
  imports: [AuditLogModule, PermissionModule, AuthzModule],
  controllers: [CustomerController],
  providers: [
    CustomerService,
    CustomerListService,
    CustomerBranchProfileService,
    CustomerRepository,
    CustomerListWithTotalsRepository,
  ],
  exports: [CustomerService, CustomerListService, CustomerRepository],
})
export class CustomerModule {}
