import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type {} from '@fastify/cookie';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { ErrorCode } from 'src/common/types/error-code';
import { AuthzService } from './authz.service';
import { LoginRequest } from './dtos/login.request';
import { RefreshTokenRequest } from './dtos/refresh.request';
import { AccessTokenEnvelopeResponse, TokenEnvelopeResponse } from './dtos/token.response';
import { AuthzGuard } from './guards/auth.guard';
import type { JwtUser } from './types/authz.types';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AuthConfig } from './auth.config';
import { requestContextOf } from 'src/common/decorators/request-context';
import type { TokenPair } from './token.service';
import { PasswordService } from './password.service';
import { ChangePasswordRequest } from './dtos/password.request';
import { UserThrottlerGuard } from 'src/common/guards/user-throttler.guard';
import { SessionSidParams } from './dtos/session.request';
import { SessionListEnvelopeResponse } from './dtos/session.response';
import { isRefreshRejected, isSessionNotFound, sessionRevokedMessages } from './auth.error';

@Controller('auth')
@ApiTags('Auth')
@ApiResponse({
  status: 401,
  description:
    'Xác thực thất bại. Các mã lỗi: LOGIN_INVALID (1100), INVALID_TOKEN (1300), TOKEN_EXPIRED (1301), SESSION_REVOKED (1303). ' +
    'TOKEN_EXPIRED: access/refresh token hết hạn, hoặc phiên của access token đã hết hạn tự nhiên (không bị thu hồi). ' +
    'SESSION_REVOKED kèm `details.reason` (khi biết lý do) và `message` theo lý do: ' +
    Object.entries(sessionRevokedMessages)
      .map(([reason, message]) => `${reason} — "${message}"`)
      .join('; ') +
    '. Không biết lý do (dữ liệu cũ) thì không có `details` và message là "Phiên đăng nhập đã bị thu hồi".',
  schema: {
    example: {
      statusCode: 401,
      code: ErrorCode.SESSION_REVOKED,
      errorCode: ErrorCode.SESSION_REVOKED,
      message: 'Bạn đã bị đăng xuất vì tài khoản đăng nhập quá 5 thiết bị',
      details: { reason: 'SESSION_LIMIT' },
    },
  },
})
export class AuthzController {
  constructor(
    private readonly auth: AuthzService,
    private readonly config: AuthConfig,
    private readonly passwords: PasswordService,
  ) {}

  private receiveToken(req: FastifyRequest, dto: { refreshToken?: string } | undefined) {
    return req.cookies[this.config.cookieName] ?? (this.config.refreshInBody ? dto?.refreshToken : undefined);
  }
  private respond(reply: FastifyReply, pair: TokenPair) {
    reply.setCookie(this.config.cookieName, pair.refreshToken, {
      ...this.config.cookieOptions,
      maxAge: this.config.refreshTtl,
    });
    reply.header('Cache-Control', 'no-store');
    return this.config.refreshInBody ? pair : { accessToken: pair.accessToken };
  }

  @Post('login')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiResponse({ status: 200, type: TokenEnvelopeResponse })
  @ApiResponse({ status: 429, description: 'Đã vượt quá số lần đăng nhập cho phép' })
  @ApiOperation({
    description:
      'Đăng nhập được trên nhiều thiết bị, tối đa 5 phiên còn sống. Đăng nhập khi đã đủ 5 phiên thì MỌI phiên cũ bị ' +
      'thu hồi (lý do SESSION_LIMIT). RT cũ của chính trình duyệt (cookie, hoặc body khi AUTH_REFRESH_IN_BODY=true) ' +
      'thuộc đúng tài khoản thì phiên đó bị thu hồi (RELOGIN) trước khi đếm. Swagger UI không cho phép đặt cookie thủ ' +
      'công. Bật AUTH_REFRESH_IN_BODY=true để kiểm thử bằng token trong body.',
  })
  async login(@Body() dto: LoginRequest, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.respond(reply, await this.auth.login(dto, requestContextOf(req), this.receiveToken(req, dto)));
  }

  @Post('refresh')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiResponse({ status: 200, type: AccessTokenEnvelopeResponse })
  @ApiOperation({
    description:
      'Dùng RT hiện tại để cấp AT mới. Không trả RT, không đặt lại cookie và không gia hạn phiên. RT hết hạn thì phải đăng nhập lại. ' +
      'Bị từ chối với INVALID_TOKEN (1300), TOKEN_EXPIRED (1301) hoặc SESSION_REVOKED (1303) thì phản hồi lỗi kèm xoá ' +
      'cookie refresh: máy bị đăng xuất chỉ nhận lý do một lần, lần sau không còn cookie nên nhận INVALID_TOKEN. Lỗi khác ' +
      '(5xx) giữ cookie.',
  })
  @ApiResponse({ status: 429, description: 'Đã vượt quá số lần làm mới token cho phép' })
  async refresh(
    @Body() dto: RefreshTokenRequest,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    try {
      return await this.auth.refreshToken(this.receiveToken(req, dto), requestContextOf(req));
    } catch (error) {
      // Cookie đặt trên chính `reply` này; ResolveExceptionFilter gửi lỗi qua cùng `reply` nên Set-Cookie vẫn đi kèm.
      if (isRefreshRejected(error)) reply.clearCookie(this.config.cookieName, this.config.cookieOptions);
      throw error;
    }
  }

  @Post('logout')
  @HttpCode(200)
  @ApiBearerAuth(AUTH_JWT)
  @UseGuards(AuthzGuard)
  @ApiOperation({
    description:
      'Thu hồi phiên được xác định bởi access token. Refresh token trong cookie/body không được dùng để chọn phiên khác.',
  })
  async logout(
    @CurrentUser() user: JwtUser,
    @Body() dto: RefreshTokenRequest,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    await this.auth.logout(user.sid, this.receiveToken(req, dto));
    reply.clearCookie(this.config.cookieName, this.config.cookieOptions);
    return { success: true };
  }

  @Post('logout-all')
  @HttpCode(200)
  @ApiBearerAuth(AUTH_JWT)
  @UseGuards(AuthzGuard)
  async logoutAll(
    @CurrentUser() user: JwtUser,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    await this.auth.logoutAll(user, requestContextOf(req));
    reply.clearCookie(this.config.cookieName, this.config.cookieOptions);
    return { success: true };
  }

  @Get('sessions')
  @ApiBearerAuth(AUTH_JWT)
  // Throttle theo NGƯỜI DÙNG như change-password; UserThrottlerGuard đứng sau AuthzGuard để đã có req.user.
  @UseGuards(AuthzGuard, UserThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiResponse({ status: 200, type: SessionListEnvelopeResponse })
  @ApiResponse({ status: 429, description: 'Xem danh sách phiên quá 30 lần/phút' })
  @ApiOperation({
    description:
      'Các phiên đăng nhập còn sống của chính mình (tối đa 5): phiên hiện tại (`current: true`) đứng đầu, rồi theo lần dùng gần nhất.',
  })
  listSessions(@CurrentUser() user: JwtUser) {
    return this.auth.listSessions(user);
  }

  @Delete('sessions/:sid')
  @HttpCode(200)
  @ApiBearerAuth(AUTH_JWT)
  @UseGuards(AuthzGuard, UserThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiResponse({ status: 429, description: 'Đăng xuất thiết bị quá 10 lần/phút' })
  @ApiResponse({ status: 200, schema: { example: { data: { success: true }, errorCode: 0, traceId: '' } } })
  @ApiResponse({
    status: 404,
    description: 'SESSION_NOT_FOUND (1304): phiên không thuộc mình, đã thu hồi hoặc đã hết hạn',
    schema: {
      example: {
        statusCode: 404,
        code: ErrorCode.SESSION_NOT_FOUND,
        errorCode: ErrorCode.SESSION_NOT_FOUND,
        message: 'Không tìm thấy phiên đăng nhập',
      },
    },
  })
  @ApiOperation({
    description:
      'Đăng xuất một thiết bị của chính mình. Máy đó nhận SESSION_REVOKED với `details.reason = REVOKED_BY_USER` ở ' +
      'request kế tiếp. `sid` là phiên hiện tại thì xử lý như POST /auth/logout (xoá cookie refresh) — cookie vẫn bị xoá ' +
      'cả khi trả 404 vì phiên hiện tại vừa bị thu hồi xen giữa.',
  })
  async revokeSession(
    @CurrentUser() user: JwtUser,
    @Param() params: SessionSidParams,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const current = params.sid === user.sid;
    try {
      await this.auth.revokeSession(user, params.sid, requestContextOf(req));
    } catch (error) {
      // Phiên hiện tại đã bị thu hồi xen giữa (AuthzGuard qua rồi mới bị thu hồi) → 404, nhưng cookie refresh của máy này
      // cũng đã chết: xoá luôn. Lỗi khác (DB...) thì giữ cookie.
      if (current && isSessionNotFound(error)) reply.clearCookie(this.config.cookieName, this.config.cookieOptions);
      throw error;
    }
    if (current) reply.clearCookie(this.config.cookieName, this.config.cookieOptions);
    return { success: true };
  }

  @ApiBearerAuth(AUTH_JWT)
  @UseGuards(AuthzGuard)
  @Get('me')
  me(@CurrentUser() user: JwtUser) {
    return this.auth.getProfileUser(user);
  }

  @Post('change-password')
  @HttpCode(200)
  @ApiBearerAuth(AUTH_JWT)
  // L5: tối đa 5 lần/phút theo NGƯỜI DÙNG (không theo IP: FE đi qua proxy chung IP) — access token bị lộ cũng không
  // dò được mật khẩu hiện tại. UserThrottlerGuard phải đứng sau AuthzGuard để đã có req.user.
  @UseGuards(AuthzGuard, UserThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiResponse({ status: 429, description: 'Thử đổi mật khẩu quá 5 lần/phút' })
  @ApiOperation({
    description:
      'Xác minh mật khẩu hiện tại, cập nhật hash bcrypt và thu hồi toàn bộ phiên trong cùng transaction. Đăng nhập lại sau khi thành công.',
  })
  async changePassword(
    @CurrentUser() user: JwtUser,
    @Body() dto: ChangePasswordRequest,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    await this.passwords.change(user, dto, requestContextOf(req));
    reply.clearCookie(this.config.cookieName, this.config.cookieOptions);
    return { success: true };
  }
}
