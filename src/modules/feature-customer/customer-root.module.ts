import { Module } from '@nestjs/common';
import { CustomerModule } from './customer/customer.module';

/**
 * Gốc của module khách hàng. Mỗi nhóm chức năng thêm một module con vào `imports` (khách, nhóm khách, địa chỉ,
 * bệnh sử...) - `AppModule` chỉ import đúng module này. Task nhóm khách và địa chỉ sẽ thêm module của chúng ở đây.
 */
@Module({
  imports: [CustomerModule],
})
export class CustomerRootModule {}
