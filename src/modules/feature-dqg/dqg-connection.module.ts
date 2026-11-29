import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { CsdlDuocModule } from 'src/providers/csdl-duoc/csdl-duoc.module';
import { AuthzModule } from '../feature-auth/authz/authz.module';
import { PermissionModule } from '../feature-auth/permission/permission.module';
import { DqgConnectionController } from './dqg-connection.controller';
import { DqgConnectionService } from './dqg-connection.service';
import { DqgPayloadBuilder } from './dqg-payload.builder';
import { DqgProducerService } from './dqg-producer.service';
import { DqgSenderService } from './dqg-sender.service';
import { DqgSubmitWorker } from './dqg-submit.worker';
import { DqgTransactionController } from './dqg-transaction.controller';
import { DqgTransactionService } from './dqg-transaction.service';

/** Kết nối chi nhánh với CSDL Dược và gửi phiếu nhập / xuất / kiểm kho lên (chiều lên). */
@Module({
  imports: [PermissionModule, AuthzModule, AuditLogModule, CsdlDuocModule],
  controllers: [DqgConnectionController, DqgTransactionController],
  providers: [
    DqgPayloadBuilder,
    DqgProducerService,
    DqgSenderService,
    DqgSubmitWorker,
    DqgConnectionService,
    DqgTransactionService,
  ],
})
export class DqgConnectionModule {}
