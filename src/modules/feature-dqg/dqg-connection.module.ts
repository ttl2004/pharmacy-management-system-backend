import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/providers/audit-log/audit-log.module';
import { CsdlDuocModule } from 'src/providers/csdl-duoc/csdl-duoc.module';
import { AuthzModule } from '../feature-auth/authz/authz.module';
import { PermissionModule } from '../feature-auth/permission/permission.module';
import { DqgConnectionController } from './dqg-connection.controller';
import { DqgConnectionService } from './dqg-connection.service';
import { DqgPayloadBuilder } from './dqg-payload.builder';

/** Kết nối chi nhánh với CSDL Dược và gửi phiếu nhập / xuất / kiểm kho lên (chiều lên). */
@Module({
  imports: [PermissionModule, AuthzModule, AuditLogModule, CsdlDuocModule],
  controllers: [DqgConnectionController],
  providers: [DqgPayloadBuilder, DqgConnectionService],
})
export class DqgConnectionModule {}
