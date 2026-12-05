import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { assistantStatsRange } from './assistant-stats-range';
import type { AssistantDislikedQuery } from './dtos/assistant-stats.query';

const DEFAULT_LIMIT = 20;

interface DislikedRow {
  messageId: string;
  askedAt: Date;
  userId: string;
  fullName: string;
  question: string;
  answer: string;
  sources: unknown;
}

/**
 * Câu trả lời bị 👎 để cải thiện RAG. Ngoại lệ duy nhất cho phép xem nội dung của người khác, nên chỉ trả đúng
 * lượt đó: không có id cuộc, tiêu đề hay lượt khác.
 */
@Injectable()
export class AssistantDislikedService {
  constructor(private readonly prisma: PrismaService) {}

  async list({ from, to, userId, page = 1, limit = DEFAULT_LIMIT }: AssistantDislikedQuery) {
    const { start, end } = assistantStatsRange(from, to);
    const byUser = userId ? Prisma.sql`AND c."userId" = ${userId}::uuid` : Prisma.empty;
    const matching = Prisma.sql`
      FROM "assistant_messages" m
      JOIN "assistant_conversations" c ON c."id" = m."conversationId"
      JOIN "users" u ON u."id" = c."userId"
      WHERE m."role" = 'ASSISTANT' AND m."rating" = 'DOWN'
        AND m."createdAt" >= ${start} AND m."createdAt" < ${end} ${byUser}
    `;
    const [rows, counted] = await Promise.all([
      this.prisma.$queryRaw<DislikedRow[]>(Prisma.sql`
        SELECT m."id"::text AS "messageId",
               m."createdAt" AS "askedAt",
               c."userId"::text AS "userId",
               u."fullName" AS "fullName",
               coalesce((
                 SELECT q."content" FROM "assistant_messages" q
                 WHERE q."conversationId" = m."conversationId" AND q."role" = 'USER' AND q."seq" < m."seq"
                 ORDER BY q."seq" DESC LIMIT 1
               ), '') AS "question",
               m."content" AS "answer",
               m."sources" AS "sources"
        ${matching}
        ORDER BY m."createdAt" DESC, m."seq" DESC
        LIMIT ${limit} OFFSET ${(page - 1) * limit}
      `),
      this.prisma.$queryRaw<{ total: number }[]>(Prisma.sql`SELECT count(*)::int AS "total" ${matching}`),
    ]);
    return {
      items: rows.map((row) => ({ ...row, sources: Array.isArray(row.sources) ? (row.sources as unknown[]) : [] })),
      page,
      limit,
      total: counted[0]?.total ?? 0,
    };
  }
}
