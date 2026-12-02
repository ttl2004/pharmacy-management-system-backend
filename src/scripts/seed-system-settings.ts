import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { AppModule } from '../app.module';
import { PrismaService } from '../common/databases/prisma.service';
import { AI_SYSTEM_SETTING_DEFAULTS } from './system-settings-ai-defaults';
import { buildDqgSystemSettingDefaults, OCR_SYSTEM_SETTING_DEFAULTS } from './system-settings-ocr-defaults';

/**
 * Chèn các key còn thiếu của các nhóm "ocr", "dqg", "ai" bằng MỘT lệnh INSERT ... ON CONFLICT DO NOTHING:
 * nguyên tử, chạy lại hay chạy đồng thời đều không ghi đè giá trị người vận hành đã sửa.
 * Không log giá trị (có thể là khóa bí mật).
 */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule);
  const logger = new Logger('SeedSystemSettingsScript');

  try {
    const prisma = app.get(PrismaService);
    const groups = [
      { group: 'ocr', defaults: OCR_SYSTEM_SETTING_DEFAULTS },
      { group: 'dqg', defaults: buildDqgSystemSettingDefaults() },
      { group: 'ai', defaults: AI_SYSTEM_SETTING_DEFAULTS },
    ];
    for (const { group, defaults } of groups) {
      const { count } = await prisma.systemSetting.createMany({
        data: defaults.map((setting) => ({ ...setting, group, value: setting.value ?? Prisma.JsonNull })),
        skipDuplicates: true,
      });
      logger.log(`Đã thêm ${count}/${defaults.length} key nhóm ${group}`);
    }
  } catch (error) {
    logger.error('Seed system settings failed', error);
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}

bootstrap();
