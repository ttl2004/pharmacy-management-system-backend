import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { OcrSettingsService } from '../../feature-system-setting/ocr-settings.service';
import { buildOcrStats, type OcrUsageRow } from './ocr-stats.aggregate';
import { ocrStatsRange } from './ocr-stats-range';
import type { OcrStatsQuery } from './dtos/ocr-stats.query';

/** Thống kê chi phí OCR toàn hệ thống. Chỉ đọc các dòng đã chốt (RECORDED). */
@Injectable()
export class OcrStatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: OcrSettingsService,
  ) {}

  async stats({ from, to, userId }: OcrStatsQuery) {
    const { start, end } = ocrStatsRange(from, to);
    const [rows, visionQuota] = await Promise.all([this.usageRows(start, end), this.settings.getVisionQuota()]);
    return buildOcrStats(rows, { from, to, userId }, visionQuota);
  }

  private usageRows(start: Date, end: Date): Promise<OcrUsageRow[]> {
    return this.prisma.$queryRaw<OcrUsageRow[]>(Prisma.sql`
      SELECT to_char((x."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD') AS "day",
             x."userId"::text AS "userId",
             coalesce(u."fullName", 'Người dùng đã xoá') AS "fullName",
             x."kind"::text AS "kind",
             CASE
               WHEN x."kind"::text = 'OCR' THEN
                 CASE x."engine"
                   WHEN 'vision' THEN 'Google Cloud Vision'
                   WHEN 'local' THEN 'OCR local'
                   ELSE coalesce(x."engine", 'PDF/DOCX text')
                 END
               ELSE coalesce(x."model", 'LLM')
             END AS "label",
             count(*)::int AS "calls",
             coalesce(sum(x."images"), 0)::float8 AS "images",
             coalesce(sum(x."freeImages"), 0)::float8 AS "freeImages",
             coalesce(sum(x."paidImages"), 0)::float8 AS "paidImages",
             coalesce(sum(x."inputTokens"), 0)::float8 AS "inputTokens",
             coalesce(sum(x."outputTokens"), 0)::float8 AS "outputTokens",
             coalesce(sum(x."costUsd"), 0)::float8 AS "costUsd",
             coalesce(sum(CASE WHEN x."kind"::text = 'OCR' THEN x."costUsd" ELSE 0 END), 0)::float8
               AS "estimatedCostUsd",
             coalesce(sum(CASE WHEN x."kind"::text = 'LLM' THEN x."costUsd" ELSE 0 END), 0)::float8
               AS "actualCostUsd",
             (count(*) FILTER (WHERE x."kind"::text = 'LLM' AND x."costUsd" IS NULL))::int AS "unpricedCalls"
      FROM "ocr_usages" x
      LEFT JOIN "users" u ON u."id" = x."userId"
      WHERE x."status" = 'RECORDED' AND x."createdAt" >= ${start} AND x."createdAt" < ${end}
      GROUP BY 1, 2, 3, 4, 5
    `);
  }
}
