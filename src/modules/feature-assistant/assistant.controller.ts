import { Body, Controller, Get, HttpCode, Logger, Post, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply } from 'fastify';
import type { OutgoingHttpHeaders } from 'node:http';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthRole } from 'src/common/types/common.enum';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import { AssistantAnswerCollector, type StreamEnd } from './assistant-answer-collector';
import { AssistantChatContextService, type RagChatRequest } from './assistant-chat-context.service';
import { AssistantCustomerAccessService } from './assistant-customer-access.service';
import { redactChatText } from './assistant-customer-redaction';
import { AssistantToolTicketService } from './tools/assistant-tool-ticket.service';
import { AssistantHistoryService } from './assistant-history.service';
import { AssistantChatRequest, AssistantFeedbackRequest } from './dtos/assistant.request';
import { CHAT_MAX_DURATION_MS, RagServiceClient } from './rag-service.client';
import { UserThrottlerGuard } from 'src/common/guards/user-throttler.guard';

const sseEvent = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** Trợ lý hỏi đáp thuốc: mọi tài khoản đã đăng nhập đều dùng được (chưa có quyền riêng). */
@Controller('assistant')
@ApiTags('Assistant')
@ApiBearerAuth(AUTH_JWT)
@ApiResponse({ status: 400, description: 'Mã lỗi: ASSISTANT_UNAVAILABLE (1610) — RAG service tắt / lỗi / lệch khoá' })
@UseGuards(AuthzGuard)
export class AssistantController {
  private readonly logger = new Logger(AssistantController.name);

  constructor(
    private readonly rag: RagServiceClient,
    private readonly history: AssistantHistoryService,
    private readonly chatContext: AssistantChatContextService,
    private readonly tickets: AssistantToolTicketService,
    private readonly customerAccess: AssistantCustomerAccessService,
  ) {}

  @Get('info')
  @ApiOperation({
    description: 'Thông tin pipeline đang chạy: tên, tính năng (history, feedback), thống kê, câu gợi ý.',
  })
  info() {
    return this.rag.getInfo();
  }

  @Post('chat')
  @UseGuards(UserThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiProduces('text/event-stream')
  @ApiOperation({
    description:
      'Hỏi đáp dạng SSE, chuyển tiếp nguyên luồng từ RAG service. Sự kiện: status, tool-start, tool-result, sources, ' +
      'delta, done, error; thêm tool-debug khi người hỏi là super admin. ' +
      'Có conversationId thì lưu câu hỏi và câu trả lời vào lịch sử (RECORD_NOT_FOUND nếu cuộc đã xoá).',
  })
  async chat(
    @Body() dto: AssistantChatRequest,
    @CurrentActor() actor: RequestActor,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    // Các trường lịch sử chỉ BE dùng; `mentions` / `cart` được đổi thành ngữ cảnh lấy từ DB trước khi sang RAG.
    const { conversationId, answerMessageId, newConversation } = dto;
    // Khách xem hồ sơ: kiểm quyền ở mỗi lượt. Tên khách không được sang AI: đổi thành mã khách (hoặc "khách").
    const { access, denied } = await this.customerAccess.resolve(actor, dto.customer);
    const redact = (text: string) => redactChatText(text, dto, access?.name, access?.code);
    const ragRequest: RagChatRequest = {
      // Mã khách dài hơn tên ngắn: cắt lại về giới hạn của RAG (question tối đa 2000 ký tự).
      question: redact(dto.question).slice(0, 2000),
      history: dto.history?.map(({ role, content }) => ({ role, content: redact(content) })),
      topK: dto.topK,
      command: dto.command,
      context: await this.chatContext.build(dto, access, denied),
      toolTicket: await this.tickets.issue(
        actor.user,
        access && { customerId: access.customerId, via: access.via },
      ),
      debug: actor.user.role === AuthRole.SUPER_ADMIN,
    };

    const abort = new AbortController();
    // `close` bắn cả khi xong bình thường lẫn khi FE ngắt (bấm Dừng) — abort sau khi xong là vô hại,
    // còn ngắt giữa chừng thì RAG service dừng gọi LLM, không tốn token.
    reply.raw.on('close', () => abort.abort());
    // L3: trần cả câu trả lời — RAG treo giữa chừng thì cắt, báo lỗi cho FE, không giữ kết nối mãi.
    let timedOut = false;
    const maxTimer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, CHAT_MAX_DURATION_MS);

    const answerId = conversationId ? answerMessageId : undefined;
    const collector = new AssistantAnswerCollector();
    const save = async (end: StreamEnd) => {
      if (answerId) await this.history.finishTurn(answerId, collector.result(end));
    };

    let upstream: Awaited<ReturnType<RagServiceClient['openChat']>>;
    try {
      if (conversationId && answerId) {
        await this.history.startTurn(actor.user.userId, {
          conversationId,
          answerMessageId: answerId,
          newConversation: newConversation === true,
          question: dto.question,
        });
      }
    } catch (error) {
      clearTimeout(maxTimer);
      throw error;
    }
    try {
      // Ném ở đây (RAG tắt, lệch khoá) thì filter lỗi chung vẫn trả JSON như mọi route.
      upstream = await this.rag.openChat(ragRequest, actor.user, abort.signal);
    } catch (error) {
      clearTimeout(maxTimer);
      // FE đã ngắt trước khi RAG kịp trả lời: không còn ai nhận, khỏi ghi lỗi lên kết nối đã đóng.
      if (abort.signal.aborted && !timedOut) return save({ kind: 'aborted' });
      await save({ kind: 'failed', message: 'Trợ lý đang bận, vui lòng thử lại sau' });
      if (abort.signal.aborted) return;
      throw error;
    }

    // Tự ghi response thô: bỏ qua nén gzip toàn cục và TransformInterceptor, cả hai sẽ giữ stream tới cuối.
    reply.hijack();
    reply.raw.writeHead(200, {
      // Giữ header các hook đã đặt (CORS, helmet, X-RateLimit-*) — hijack không tự gửi chúng.
      ...(reply.getHeaders() as OutgoingHttpHeaders),
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    let end: StreamEnd = { kind: 'closed' };
    try {
      for await (const chunk of upstream) {
        // Chuyển về FE trước rồi mới đọc ké, để việc lưu không làm chậm luồng.
        reply.raw.write(chunk);
        collector.push(chunk as Uint8Array);
      }
      if (abort.signal.aborted) end = { kind: 'aborted' };
    } catch (error) {
      if (timedOut) {
        this.logger.warn(`Trợ lý RAG trả lời quá ${CHAT_MAX_DURATION_MS / 1000} giây, đã cắt`);
        end = { kind: 'failed', message: 'Trợ lý trả lời quá lâu, vui lòng hỏi lại' };
      } else if (!abort.signal.aborted) {
        this.logger.warn(`Stream trợ lý RAG bị ngắt: ${String(error)}`);
        end = { kind: 'failed', message: 'Mất kết nối tới trợ lý RAG giữa chừng' };
      } else {
        end = { kind: 'aborted' };
      }
      if (end.kind === 'failed') reply.raw.write(sseEvent('error', { message: end.message }));
    } finally {
      clearTimeout(maxTimer);
      // Lưu xong rồi mới đóng luồng: FE chỉ cho đánh giá sau khi luồng đóng.
      await save(end);
      reply.raw.end();
    }
  }

  @Post('feedback')
  @HttpCode(204)
  @ApiOperation({ description: 'Đánh giá câu trả lời đã lưu trong lịch sử; gửi lại thì ghi đè.' })
  async feedback(@Body() dto: AssistantFeedbackRequest, @CurrentActor() actor: RequestActor): Promise<void> {
    const { ragAnswerId } = await this.history.rate(actor.user.userId, dto.answerId, dto.rating);
    if (!ragAnswerId) return;
    // RAG có hỗ trợ đánh giá thì chuyển tiếp thêm; đánh giá đã lưu ở BE nên lỗi ở đây chỉ ghi log.
    try {
      await this.rag.sendFeedback({ ...dto, answerId: ragAnswerId }, actor.user);
    } catch (error) {
      this.logger.warn(`Không chuyển được đánh giá sang RAG: ${String(error)}`);
    }
  }
}
