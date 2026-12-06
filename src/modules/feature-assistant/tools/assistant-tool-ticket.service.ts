import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHmac, randomUUID } from 'node:crypto';
import { ErrorCode } from 'src/common/types/error-code';
import { authError } from '../../feature-auth/authz/auth.error';
import type { JwtUser } from '../../feature-auth/authz/types/authz.types';
import { CHAT_MAX_DURATION_MS } from '../rag-service.client';

const AUDIENCE = 'assistant-tools';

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

  issue(user: JwtUser): Promise<string> {
    return this.jwt.signAsync(
      { sub: user.userId, sid: user.sid },
      { algorithm: 'HS256', audience: AUDIENCE, expiresIn: CHAT_MAX_DURATION_MS / 1000, jwtid: randomUUID() },
    );
  }

  async verify(ticket: string): Promise<{ userId: string; sid: string }> {
    let payload: { sub?: unknown; sid?: unknown };
    try {
      payload = await this.jwt.verifyAsync(ticket, { algorithms: ['HS256'], audience: AUDIENCE });
    } catch {
      throw authError(ErrorCode.INVALID_TOKEN);
    }
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') {
      throw authError(ErrorCode.INVALID_TOKEN);
    }
    return { userId: payload.sub, sid: payload.sid };
  }
}
