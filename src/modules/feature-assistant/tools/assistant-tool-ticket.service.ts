import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHmac, randomUUID } from 'node:crypto';
import { ErrorCode } from 'src/common/types/error-code';
import { authError } from '../../feature-auth/authz/auth.error';
import type { JwtUser } from '../../feature-auth/authz/types/authz.types';
import type { HealthViewVia } from '../../feature-customer/health-record/health-record.constants';
import { CHAT_MAX_DURATION_MS } from '../rag-service.client';

const AUDIENCE = 'assistant-tools';
const VIEW_VIA: readonly string[] = ['BRANCH', 'COUNTER_LOOKUP', 'CHAIN'] satisfies HealthViewVia[];

/** Khách mà vé cho phép xem hồ sơ trong lượt này. */
export interface ToolTicketCustomer {
  customerId: string;
  via: HealthViewVia;
}

/**
 * Vé công cụ: cấp cho mỗi lượt hỏi, RAG gửi lại nguyên văn khi gọi công cụ thay người hỏi. Ký bằng khoá riêng chỉ
 * backend biết nên RAG không tự xưng là ai được; sống đúng bằng trần thời gian của một câu trả lời.
 */
@Injectable()
export class AssistantToolTicketService {
  private readonly jwt: JwtService;

  constructor(config: ConfigService) {
    // Khoá suy ra từ khoá access token: không thêm biến môi trường, mà vé và access token vẫn không dùng thay nhau.
    const secret = createHmac('sha256', config.getOrThrow<string>('JWT_ACCESS_SECRET')).update(AUDIENCE).digest('hex');
    this.jwt = new JwtService({ secret });
  }

  /**
   * `customer`: khách người hỏi được phép xem hồ sơ ở lượt này (BE đã kiểm quyền khi dựng ngữ cảnh). Nằm trong vé để
   * RAG/LLM không bao giờ cần biết id khách; route công cụ chỉ đọc khách từ vé, không nhận từ body.
   */
  issue(user: JwtUser, customer?: ToolTicketCustomer | null): Promise<string> {
    return this.jwt.signAsync(
      { sub: user.userId, sid: user.sid, ...(customer ? { cid: customer.customerId, hv: customer.via } : {}) },
      { algorithm: 'HS256', audience: AUDIENCE, expiresIn: CHAT_MAX_DURATION_MS / 1000, jwtid: randomUUID() },
    );
  }

  async verify(ticket: string): Promise<{ userId: string; sid: string; customer: ToolTicketCustomer | null }> {
    let payload: { sub?: unknown; sid?: unknown; cid?: unknown; hv?: unknown };
    try {
      payload = await this.jwt.verifyAsync(ticket, { algorithms: ['HS256'], audience: AUDIENCE });
    } catch {
      throw authError(ErrorCode.INVALID_TOKEN);
    }
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') {
      throw authError(ErrorCode.INVALID_TOKEN);
    }
    // Claim khách sai dạng thì coi như vé không mang khách (vé vẫn dùng được cho các công cụ khác).
    const customer: ToolTicketCustomer | null =
      typeof payload.cid === 'string' && VIEW_VIA.includes(payload.hv as HealthViewVia)
        ? { customerId: payload.cid, via: payload.hv as HealthViewVia }
        : null;
    return { userId: payload.sub, sid: payload.sid, customer };
  }
}
