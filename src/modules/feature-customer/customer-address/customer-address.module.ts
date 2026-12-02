import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { AuthzModule } from '../../feature-auth/authz/authz.module';
import { PermissionModule } from '../../feature-auth/permission/permission.module';
import { CustomerModule } from '../customer/customer.module';
import { CustomerAddressController } from './customer-address.controller';
import { CustomerAddressRepository } from './customer-address.repository';
import { CustomerAddressService } from './customer-address.service';

/** Cần `CustomerModule` để dùng `CustomerRepository` (kiểm khách có nằm trong phạm vi chi nhánh không). */
@Module({
  imports: [AuditLogModule, PermissionModule, AuthzModule, CustomerModule],
  controllers: [CustomerAddressController],
  providers: [CustomerAddressService, CustomerAddressRepository],
})
export class CustomerAddressModule {}
