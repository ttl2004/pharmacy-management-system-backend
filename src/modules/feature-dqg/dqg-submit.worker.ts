import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DqgProducerService } from './dqg-producer.service';
import { DqgSenderService } from './dqg-sender.service';

/**
 * Chạy nền: chỉ lập phiếu "Chưa gửi" từ sổ kho mỗi 30 s (không gọi CSDL Dược) và dựng lại phiếu `dirty`. Gửi và kiểm tra
 * kết quả do người dùng bấm (`DqgTransactionController`). Mỗi bước tự chặn chạy chồng.
 */
@Injectable()
export class DqgSubmitWorker {
  private readonly logger = new Logger(DqgSubmitWorker.name);

  constructor(
    private readonly producer: DqgProducerService,
    private readonly sender: DqgSenderService,
  ) {}

  @Cron('*/30 * * * * *')
  async scan(): Promise<void> {
    try {
      await this.producer.scan();
      await this.sender.refreshDirtyDue();
    } catch (error) {
      this.logger.error('Lỗi quét sổ kho lập phiếu CSDL Dược', error as Error);
    }
  }
}
