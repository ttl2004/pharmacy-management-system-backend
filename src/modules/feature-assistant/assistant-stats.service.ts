import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { assistantStatsRange } from './assistant-stats-range';
import { buildAssistantStats, type MessageRow, type UsageRow } from './assistant-stats.aggregate';
import type { AssistantStatsQuery } from './dtos/assistant-stats.query';
import { CHAT_MAX_DURATION_MS } from './rag-service.client';

/** Thống kê chatbot toàn hệ thống. Cuộc đã xoá mềm vẫn được tính: tiền đã tiêu, đánh giá vẫn giữ. */
@Injectable()
export class AssistantStatsService {
  constructor(private readonly prisma: PrismaService) {}

  async stats({ from, to, userId }: AssistantStatsQuery) {
    const { start, end } = assistantStatsRange(from, to);
    const [messages, usages] = await Promise.all([this.messageRows(start, end), this.usageRows(start, end)]);
    return buildAssistantStats(messages, usages, { from, to, userId });
  }

  private messageRows(start: Date, end: Date): Promise<MessageRow[]> {
    // Câu trả lời còn trong hạn STREAMING đang được sinh, chưa thể nói là thiếu số liệu.
    const streamingSince = new Date(Date.now() - CHAT_MAX_DURATION_MS);
    return this.prisma.$queryRaw<MessageRow[]>(Prisma.sql`
      SELECT c."userId"::text AS "userId",
             u."fullName" AS "fullName",
             (count(DISTINCT m."conversationId") FILTER (WHERE m."role" = 'USER'))::int AS "conversations",
             (count(*) FILTER (WHERE m."role" = 'USER'))::int AS "questions",
             (count(*) FILTER (WHERE m."role" = 'ASSISTANT' AND m."status" = 'DONE'))::int AS "doneAnswers",
             (count(*) FILTER (
               WHERE m."role" = 'ASSISTANT'
                 AND NOT (m."status" = 'STREAMING' AND m."createdAt" >= ${streamingSince})
                 AND NOT EXISTS (
                   SELECT 1 FROM "assistant_usages" x WHERE x."messageId" = m."id" AND x."kind" = 'LLM'
                 )
             ))::int AS "answersWithoutUsage",
             (count(*) FILTER (WHERE m."rating" = 'UP'))::int AS "ratingUp",
             (count(*) FILTER (WHERE m."rating" = 'DOWN'))::int AS "ratingDown"
      FROM "assistant_messages" m
      JOIN "assistant_conversations" c ON c."id" = m."conversationId"
      JOIN "users" u ON u."id" = c."userId"
      WHERE m."createdAt" >= ${start} AND m."createdAt" < ${end}
      GROUP BY c."userId", u."fullName"
    `);
  }

  private usageRows(start: Date, end: Date): Promise<UsageRow[]> {
    return this.prisma.$queryRaw<UsageRow[]>(Prisma.sql`
      SELECT to_char((x."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD') AS "day",
             c."userId"::text AS "userId",
             u."fullName" AS "fullName",
             x."model" AS "model",
             x."kind"::text AS "kind",
             count(*)::int AS "calls",
             sum(x."inputTokens")::float8 AS "inputTokens",
             sum(x."outputTokens")::float8 AS "outputTokens",
             coalesce(sum(x."costUsd"), 0)::float8 AS "costUsd",
             (count(*) FILTER (WHERE x."costUsd" IS NULL))::int AS "unpricedCalls"
      FROM "assistant_usages" x
      JOIN "assistant_messages" m ON m."id" = x."messageId"
      JOIN "assistant_conversations" c ON c."id" = m."conversationId"
      JOIN "users" u ON u."id" = c."userId"
      WHERE x."createdAt" >= ${start} AND x."createdAt" < ${end}
      GROUP BY 1, c."userId", u."fullName", x."model", x."kind"
    `);
  }
}
