import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type AssistantMessage } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorCode } from 'src/common/types/error-code';
import type { TurnResult } from './assistant-answer-collector';
import { CHAT_MAX_DURATION_MS } from './rag-service.client';

const TITLE_MAX_CHARS = 200;
const ERROR_MAX_CHARS = 300;
const LIST_LIMIT = 200;
/** Dòng trả lời còn STREAMING quá trần một câu trả lời: BE đã khởi động lại giữa chừng. */
const INTERRUPTED_MESSAGE = 'Câu trả lời bị gián đoạn, vui lòng hỏi lại';

export interface NewTurn {
  conversationId: string;
  answerMessageId: string;
  newConversation: boolean;
  question: string;
}

const notFound = () =>
  new NotFoundException({
    code: ErrorCode.RECORD_NOT_FOUND,
    message: 'Cuộc trò chuyện này đã bị xóa hoặc không tồn tại',
  });

/** Lịch sử trò chuyện với trợ lý. Mọi truy vấn đều lọc theo chủ cuộc trò chuyện và bỏ cuộc đã xoá mềm. */
@Injectable()
export class AssistantHistoryService {
  private readonly logger = new Logger(AssistantHistoryService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Lưu câu hỏi và giữ chỗ cho câu trả lời trước khi gọi RAG. */
  async startTurn(userId: string, turn: NewTurn): Promise<void> {
    const { conversationId, answerMessageId, newConversation, question } = turn;
    await this.prisma.$transaction(async (tx) => {
      if (newConversation) {
        // Bỏ qua nếu đã có: hỏi lại ngay sau khi Dừng có thể đua với lượt trước đang tạo cùng cuộc.
        await tx.assistantConversation.createMany({
          data: [{ id: conversationId, userId, title: question.slice(0, TITLE_MAX_CHARS) }],
          skipDuplicates: true,
        });
      }
      // Một câu lệnh vừa kiểm tra chủ / chưa xoá vừa khoá dòng, nên xoá chen ngang không lọt.
      const { count } = await tx.assistantConversation.updateMany({
        where: { id: conversationId, userId, isDeleted: false },
        data: { updatedAt: new Date() },
      });
      if (!count) throw notFound();
      // Tạo lần lượt để `seq` của câu hỏi luôn nhỏ hơn câu trả lời.
      await tx.assistantMessage.create({ data: { conversationId, role: 'USER', content: question } });
      await tx.assistantMessage.create({
        data: { id: answerMessageId, conversationId, role: 'ASSISTANT', status: 'STREAMING' },
      });
    });
  }

  /** Ghi kết quả câu trả lời, kể cả khi cuộc vừa bị xoá mềm. Không ném: luồng trả về FE không được hỏng vì lưu. */
  async finishTurn(answerMessageId: string, result: TurnResult): Promise<void> {
    const answer = {
      where: { id: answerMessageId },
      data: {
        content: result.content,
        status: result.status,
        error: result.error?.slice(0, ERROR_MAX_CHARS) ?? null,
        sources: result.sources ? (result.sources as Prisma.InputJsonValue) : Prisma.DbNull,
        toolResults: result.toolResults ? (result.toolResults as Prisma.InputJsonValue) : Prisma.DbNull,
        debugTrace: result.debugTrace ? (result.debugTrace as Prisma.InputJsonValue) : Prisma.DbNull,
        ragAnswerId: result.ragAnswerId,
        corpusVersion: result.corpusVersion,
      },
    };
    try {
      if (result.usage.length) {
        try {
          await this.prisma.$transaction(async (tx) => {
            await tx.assistantMessage.update(answer);
            await tx.assistantUsage.createMany({
              data: result.usage.map((entry) => ({ ...entry, messageId: answerMessageId })),
            });
          });
          return;
        } catch (error) {
          // Số liệu thống kê không được kéo theo câu trả lời: lưu lại riêng câu trả lời.
          this.logger.error(`Bỏ số liệu usage của câu trả lời ${answerMessageId}: ${String(error)}`);
        }
      }
      await this.prisma.assistantMessage.update(answer);
    } catch (error) {
      this.logger.error(`Không lưu được câu trả lời ${answerMessageId}: ${String(error)}`);
    }
  }

  async list(userId: string) {
    const rows = await this.prisma.assistantConversation.findMany({
      where: { userId, isDeleted: false },
      orderBy: { updatedAt: 'desc' },
      take: LIST_LIMIT,
      select: { id: true, title: true, updatedAt: true },
    });
    return { conversations: rows };
  }

  /** `includeDebug`: người xem hiện đang là super admin. */
  async get(userId: string, id: string, includeDebug: boolean) {
    const row = await this.prisma.assistantConversation.findFirst({
      where: { id, userId, isDeleted: false },
      include: { messages: { orderBy: { seq: 'asc' } } },
    });
    if (!row) throw notFound();
    return { id: row.id, title: row.title, updatedAt: row.updatedAt, messages: row.messages.map((m) => toMessageView(m, includeDebug)) };
  }

  async remove(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.assistantConversation.updateMany({
      where: { id, userId, isDeleted: false },
      data: { isDeleted: true, deletedAt: new Date() },
    });
    if (!count) throw notFound();
  }

  /** Đánh giá một câu trả lời đã hoàn tất của chính mình; gửi lại thì ghi đè. */
  async rate(userId: string, messageId: string, rating: 'up' | 'down') {
    const row = await this.prisma.assistantMessage.findFirst({
      where: { id: messageId, role: 'ASSISTANT', status: 'DONE', conversation: { userId, isDeleted: false } },
      select: { ragAnswerId: true },
    });
    if (!row) throw notFound();
    await this.prisma.assistantMessage.update({
      where: { id: messageId },
      data: { rating: rating === 'up' ? 'UP' : 'DOWN', ratedAt: new Date() },
    });
    return { ragAnswerId: row.ragAnswerId };
  }
}

function toMessageView(m: AssistantMessage, includeDebug: boolean) {
  const interrupted = m.status === 'STREAMING' && Date.now() - m.createdAt.getTime() > CHAT_MAX_DURATION_MS;
  const status = interrupted ? 'ERROR' : m.status;
  return {
    id: m.id,
    role: m.role.toLowerCase(),
    content: m.content,
    status: status?.toLowerCase() ?? null,
    error: interrupted ? INTERRUPTED_MESSAGE : m.error,
    sources: Array.isArray(m.sources) ? m.sources : [],
    toolResults: Array.isArray(m.toolResults) ? m.toolResults : [],
    debugTrace: includeDebug && Array.isArray(m.debugTrace) ? m.debugTrace : [],
    rating: m.rating?.toLowerCase() ?? null,
  };
}
