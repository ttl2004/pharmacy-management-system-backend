import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ConflictException,
  ExceptionFilter,
  ForbiddenException,
  HttpException,
  Logger,
  MethodNotAllowedException,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ErrorCode } from '../types/error-code';
import { ErrorException } from './error.exception';
import { FastifyReply, FastifyRequest } from 'fastify';
import { maskPhonesInText } from '../utils/mask.util';

@Catch()
export class ResolveExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ResolveExceptionFilter.name);

  private getErrorCodeFromHttpException(exception: HttpException): ErrorCode {
    if (exception instanceof NotFoundException) {
      return ErrorCode.HTTP_NOT_FOUND;
    }
    if (exception instanceof BadRequestException) {
      return ErrorCode.HTTP_BAD_REQUEST;
    }
    if (exception instanceof UnauthorizedException) {
      return ErrorCode.HTTP_UNAUTHORIZED;
    }
    if (exception instanceof ForbiddenException) {
      return ErrorCode.HTTP_FORBIDDEN;
    }
    if (exception instanceof MethodNotAllowedException) {
      return ErrorCode.HTTP_METHOD_NOT_ALLOWED;
    }
    if (exception instanceof ConflictException) {
      return ErrorCode.HTTP_CONFLICT;
    }
    if (exception instanceof UnprocessableEntityException) {
      return ErrorCode.HTTP_UNPROCESSABLE_ENTITY;
    }

    return ErrorCode.HTTP_INTERNAL_SERVER_ERROR;
  }

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();

    let message: string;
    let errorCode: ErrorCode;
    let statusCode = 500;
    let code: ErrorCode | undefined;
    let details: Record<string, unknown> | undefined;

    if (exception instanceof ErrorException) {
      message = exception.message;
      errorCode = exception.errorCode;
      statusCode = 400;
      details = exception.details;
    } else if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const body = exception.getResponse();
      const parsed =
        typeof body === 'object'
          ? (body as { code?: unknown; message?: string | string[]; details?: unknown })
          : undefined;
      message = Array.isArray(parsed?.message) ? parsed.message.join('; ') : (parsed?.message ?? exception.message);
      errorCode = this.getErrorCodeFromHttpException(exception);
      // Exception tự mang mã lỗi riêng (ví dụ authError) thì mã đó thắng mã suy ra từ loại HTTP.
      if (typeof parsed?.code === 'number') {
        code = parsed.code as ErrorCode;
        errorCode = code;
        // Chỉ exception tự mang mã lỗi mới được kèm `details` (vd. lý do thu hồi phiên của SESSION_REVOKED).
        if (parsed.details && typeof parsed.details === 'object' && !Array.isArray(parsed.details)) {
          details = parsed.details as Record<string, unknown>;
        }
      }
      if (statusCode === 429) {
        errorCode = ErrorCode.HTTP_TOO_MANY_REQUESTS;
        message = 'Đã vượt quá số yêu cầu cho phép. Vui lòng thử lại sau';
      }
    } else {
      message = 'Lỗi máy chủ nội bộ';
      errorCode = ErrorCode.INTERNAL_SERVER_ERROR;
    }

    // Lỗi phía máy chủ (5xx): ghi đủ nguyên nhân + stack để còn tra được. Không ghi body/header (có thể chứa mật khẩu,
    // token); `requestId` để nối với dòng log request của pino. Lỗi 4xx là lỗi người dùng — không ghi để log khỏi rác.
    if (statusCode >= 500) {
      this.logger.error(
        `${request.method} ${maskPhonesInText(request.url)} → ${statusCode} (requestId=${String(request.id)})`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    response
      .status(statusCode)
      .header('content-type', 'application/json')
      .send({
        timestamp: new Date().toISOString(),
        path: request.url,
        message: message,
        errorCode: errorCode,
        code,
        statusCode,
        // Chỉ thêm khoá `details` khi lỗi có kèm dữ liệu: body các lỗi khác giữ nguyên như cũ.
        ...(details !== undefined && { details }),
      });
  }
}
