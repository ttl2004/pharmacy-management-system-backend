import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { AppModule } from '../app.module';
import { PrismaService } from '../common/databases/prisma.service';
import { OCR_SYSTEM_SETTING_DEFAULTS } from './system-settings-ocr-defaults';

/**
 * Chèn các key còn thiếu của nhóm "ocr" bằng MỘT lệnh INSERT ... ON CONFLICT DO NOTHING:
 * nguyên tử, chạy lại hay chạy đồng thời đều không ghi đè giá trị người vận hành đã sửa.
 * Không log giá trị (có thể là khóa bí mật).
 */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule);
  const logger = new Logger('SeedSystemSettingsScript');

  try {
    const { count } = await app.get(PrismaService).systemSetting.createMany({
      data: OCR_SYSTEM_SETTING_DEFAULTS.map((setting) => ({
        ...setting,
        group: 'ocr',
        value: setting.value ?? Prisma.JsonNull,
      })),
      skipDuplicates: true,
    });
    logger.log(`Đã thêm ${count}/${OCR_SYSTEM_SETTING_DEFAULTS.length} key nhóm ocr`);
  } catch (error) {
    logger.error('Seed system settings failed', error);
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}

bootstrap();
