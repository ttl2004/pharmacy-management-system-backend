import { Module } from '@nestjs/common';
import { CsdlDuocCatalogClient } from './csdl-duoc-catalog.client';
import { CsdlDuocHttpClient } from './csdl-duoc-http.client';
import { CsdlDuocTransactionClient } from './csdl-duoc-transaction.client';
import { DqgAccountService } from './dqg-account.service';
import { DqgCryptoService } from './dqg-crypto.service';
import { DqgRuntimeSettingsService } from './dqg-runtime-settings.service';

/** Client CSDL Dược dùng chung: token theo tài khoản + một bộ giới hạn tốc độ cho đồng bộ danh mục và gửi phiếu. */
@Module({
  providers: [
    DqgCryptoService,
    DqgRuntimeSettingsService,
    CsdlDuocHttpClient,
    DqgAccountService,
    CsdlDuocCatalogClient,
    CsdlDuocTransactionClient,
  ],
  exports: [
    DqgAccountService,
    CsdlDuocCatalogClient,
    CsdlDuocTransactionClient,
    CsdlDuocHttpClient,
    DqgRuntimeSettingsService,
  ],
})
export class CsdlDuocModule {}
