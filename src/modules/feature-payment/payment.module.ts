import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { AuthzModule } from '../feature-auth/authz/authz.module';
import { PermissionModule } from '../feature-auth/permission/permission.module';
import { OrderModule } from '../feature-sales/order/order.module';
import { BankTransactionController } from './bank-transaction.controller';
import { BankTransactionService } from './bank-transaction.service';
import { PaymentAccountController } from './payment-account.controller';
import { PaymentAccountService } from './payment-account.service';
import { BankTransactionProcessor } from './webhook/bank-transaction.processor';
import { PaymentWebhookController } from './webhook/payment-webhook.controller';

/** Tài khoản nhận tiền, webhook SePay / Pay2S và giao dịch ngân hàng (PHA-51). */
@Module({
  imports: [PermissionModule, AuthzModule, AuditLogModule, OrderModule],
  controllers: [PaymentAccountController, BankTransactionController, PaymentWebhookController],
  providers: [PaymentAccountService, BankTransactionService, BankTransactionProcessor],
})
export class PaymentModule {}
