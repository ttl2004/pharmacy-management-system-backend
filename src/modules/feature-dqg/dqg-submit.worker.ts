import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DqgProducerService } from './dqg-producer.service';
import { DqgSenderService } from './dqg-sender.service';

/**
 * Lịch gửi phiếu lên CSDL Dược: quét sổ kho 30 s, gửi 15 s, hỏi trạng thái 15 s. Chỉ chạy khi `DQG_SUBMIT_ENABLED=true`
 * (đọc ở mỗi lượt). Mỗi bước tự chặn chạy chồng; `POST /integrations/dqg/transactions/scan` chạy tay cả ba bước.
 */
@Injectable()
export class DqgSubmitWorker {
  private readonly logger = new Logger(DqgSubmitWorker.name);

  constructor(
    private readonly producer: DqgProducerService,
    private readonly sender: DqgSenderService,
    private readonly config: ConfigService,
  ) {}

  @Cron('*/30 * * * * *')
  scan(): Promise<void> {
    return this.run('quét sổ kho', () => this.producer.scan());
  }

  @Cron('*/15 * * * * *')
  send(): Promise<void> {
    return this.run('gửi phiếu', () => this.sender.sendDue());
  }

  @Cron('*/15 * * * * *')
  poll(): Promise<void> {
    return this.run('hỏi trạng thái phiếu', () => this.sender.pollDue());
  }

  private async run(label: string, task: () => Promise<unknown>): Promise<void> {
    if (this.config.get<string>('DQG_SUBMIT_ENABLED') !== 'true') return;
    try {
      await task();
    } catch (error) {
      this.logger.error(`Lỗi ${label} CSDL Dược`, error as Error);
    }
  }
}
