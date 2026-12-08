import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { ErrorCode } from 'src/common/types/error-code';
import { authError } from '../../feature-auth/authz/auth.error';
import { SessionUserResolver } from '../../feature-auth/authz/session-user.resolver';
import type { JwtUser } from '../../feature-auth/authz/types/authz.types';
import { AssistantToolTicketService, type ToolTicketCustomer } from './assistant-tool-ticket.service';

/** Request của route công cụ: `user` (người hỏi) và khách mà vé cho phép xem hồ sơ (null nếu lượt không @ khách). */
export type AssistantToolRequest = FastifyRequest & { user?: JwtUser; assistantCustomer?: ToolTicketCustomer | null };

const header = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

const sameKey = (given: string, expected: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * Cửa vào của `/internal/assistant-tools/*`: đúng khoá nội bộ (RAG) VÀ vé của người đang hỏi. Qua được thì
 * `request.user` giống hệt route thường, nên `PermissionGuard`, phạm vi chi nhánh áp như người đó tự gọi.
 * Chưa đặt `RAG_INTERNAL_KEY` thì từ chối hết (khác chiều BE -> RAG, nơi khoá trống nghĩa là không kiểm).
 */
@Injectable()
export class AssistantToolGuard implements CanActivate {
  private readonly logger = new Logger(AssistantToolGuard.name);

  constructor(
    private readonly config: ConfigService,
    private readonly tickets: AssistantToolTicketService,
    private readonly sessionUsers: SessionUserResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AssistantToolRequest>();
    const internalKey = this.config.get<string>('RAG_INTERNAL_KEY');
    if (!internalKey) {
      this.logger.error('Chưa đặt RAG_INTERNAL_KEY: từ chối mọi lời gọi công cụ của trợ lý');
      throw authError(ErrorCode.INVALID_TOKEN);
    }
    if (!sameKey(header(request.headers['x-internal-key']), internalKey)) throw authError(ErrorCode.INVALID_TOKEN);
    const { userId, sid, customer } = await this.tickets.verify(header(request.headers['x-tool-ticket']));
    request.user = await this.sessionUsers.resolve(userId, sid);
    request.assistantCustomer = customer;
    return true;
  }
}
