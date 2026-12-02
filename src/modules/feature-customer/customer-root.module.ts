import { Module } from '@nestjs/common';
import { CustomerAddressModule } from './customer-address/customer-address.module';
import { CustomerGroupModule } from './customer-group/customer-group.module';
import { CustomerModule } from './customer/customer.module';
import { HealthRecordModule } from './health-record/health-record.module';

/**
 * Gốc của module khách hàng. Mỗi nhóm chức năng thêm một module con vào `imports` (khách, nhóm khách, địa chỉ,
 * bệnh sử...) - `AppModule` chỉ import đúng module này.
 */
@Module({
  imports: [CustomerModule, CustomerGroupModule, CustomerAddressModule, HealthRecordModule],
})
export class CustomerRootModule {}
