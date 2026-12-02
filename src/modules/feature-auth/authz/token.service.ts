import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Cron } from '@nestjs/schedule';
import { Auth, Prisma, Role, SessionRevokeReason, User, UserStatus } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorCode } from 'src/common/types/error-code';
import type { RequestContext } from 'src/common/decorators/request-context';
import { SecurityEventService } from 'src/providers/security-event/security-event.service';
import type { SecurityEventInput } from 'src/providers/security-event/security-event.service';
import { isStaffRole } from '../permission/staff-role';
import { AuthConfig, MAX_SESSIONS_PER_USER } from './auth.config';
import { authError, sessionNotFoundError, sessionRevokedError } from './auth.error';
import { SessionStore, SessionTransactions } from './session.store';
import type { JwtUser } from './types/authz.types';
import { describeUserAgent } from './user-agent.util';

export interface TokenMetadata {
  userAgent?: string;
  ip?: string;
}
export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

/** Một phiên còn sống trong danh sách "thiết bị đang đăng nhập" — không có `tokenHash` hay `id` nội bộ. */
export interface ActiveSession {
  sid: string;
  device: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date;
  current: boolean;
}

type UserWithRole = User & { role: Role };

@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly transactions: SessionTransactions,
    private readonly sessions: SessionStore,
    private readonly jwt: JwtService,
    private readonly config: AuthConfig,
    private readonly security: SecurityEventService,
  ) {}

  private hash(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private async issue(tx: Prisma.TransactionClient, user: UserWithRole, sid: string, metadata: TokenMetadata) {
    const raw = randomBytes(64).toString('base64url');
    await tx.refreshToken.create({
      data: {
        userId: user.id,
        sid,
        tokenHash: this.hash(raw),
        expiresAt: new Date(Date.now() + this.config.refreshTtl * 1000),
        revokedAt: null,
        replacedById: null,
        lastUsedAt: null,
        // Cắt theo đúng độ dài cột: userAgent varchar(300), ip varchar(45).
        userAgent: metadata.userAgent?.slice(0, 300) ?? null,
        ip: metadata.ip?.slice(0, 45) ?? null,
      },
    });
    const accessToken = await this.jwt.signAsync({ sub: user.id, role: user.role.code, sid, jti: randomUUID() });
    return { accessToken, refreshToken: raw };
  }

  /**
   * Đăng nhập nhiều thiết bị, tối đa `MAX_SESSIONS_PER_USER` phiên còn sống. Trong cùng transaction, khoá theo người
   * dùng (hai lần đăng nhập song song không cùng đếm thấy 4 phiên rồi cùng cấp thêm):
   * 1. `previousRefreshToken` (RT cũ trên chính trình duyệt này) thuộc đúng người đang đăng nhập → thu hồi phiên đó
   *    (`RELOGIN`) để đăng nhập lại không chiếm thêm một chỗ. RT của người khác thì bỏ qua.
   * 2. Còn đủ `MAX_SESSIONS_PER_USER` phiên sống → thu hồi TẤT CẢ (`SESSION_LIMIT`); ít hơn thì giữ nguyên.
   * 3. Cấp phiên mới.
   */
  async login(auth: Auth, ctx: RequestContext, previousRefreshToken?: string): Promise<TokenPair> {
    const metadata: TokenMetadata = { userAgent: ctx.userAgent ?? undefined, ip: ctx.ip ?? undefined };
    const sid = randomUUID();
    const pair = await this.transactions.forUser(auth.userId, async (tx) => {
      // Kiểm tra lại thông tin đăng nhập sau khi lấy khóa: mật khẩu có thể đã được đổi
      // trong lúc bcrypt đang so sánh với thông tin đăng nhập trước đó.
      const current = await tx.auth.findFirst({ where: { id: auth.id, isDeleted: false } });
      const user = await tx.user.findFirst({
        where: { id: auth.userId, isDeleted: false, status: UserStatus.ACTIVE },
        include: { role: true },
      });
      if (!current || current.password !== auth.password || !user) throw authError(ErrorCode.LOGIN_INVALID);
      const now = new Date();
      if (previousRefreshToken) {
        // Lọc theo `userId`: cookie còn sót của người khác trên cùng máy không được thu hồi phiên của họ.
        await tx.refreshToken.updateMany({
          where: { tokenHash: this.hash(previousRefreshToken), userId: user.id, revokedAt: null },
          data: { revokedAt: now, revokeReason: SessionRevokeReason.RELOGIN },
        });
      }
      const live = { userId: user.id, revokedAt: null, expiresAt: { gt: now } };
      const liveCount = await tx.refreshToken.count({ where: live });
      const events: SecurityEventInput[] = [];
      const staff = isStaffRole(user.role.code);
      if (liveCount >= MAX_SESSIONS_PER_USER) {
        const revoked = await tx.refreshToken.updateMany({
          where: live,
          data: { revokedAt: now, revokeReason: SessionRevokeReason.SESSION_LIMIT },
        });
        if (staff) {
          events.push({
            type: 'AUTH.SESSION_LIMIT_EXCEEDED',
            actorId: user.id,
            actorRoleCode: user.role.code,
            sessionId: sid,
            context: ctx,
            metadata: { limit: MAX_SESSIONS_PER_USER, revokedCount: revoked.count },
          });
        }
      }
      const issued = await this.issue(tx, user, sid, metadata);
      // Cùng transaction: đăng nhập rollback thì không còn dòng LOGIN_OK/SESSION_LIMIT_EXCEEDED.
      if (staff) {
        events.push({
          type: 'AUTH.LOGIN_OK',
          actorId: user.id,
          actorRoleCode: user.role.code,
          sessionId: sid,
          context: ctx,
        });
        await this.security.record(events, tx);
      }
      return issued;
    });
    await this.sessions.activate(sid, auth.userId, this.config.refreshTtl);
    return pair;
  }

  /**
   * Cấp AT mới từ RT. Không cần transaction hay khoá: chỉ đọc phiên và ghi lần sử dụng. Phiên bị thu hồi xen giữa
   * thì AT vừa cấp cũng không dùng được — mỗi request đều kiểm phiên (`SessionStore.isActive`).
   */
  async refresh(raw: string | undefined, ctx: RequestContext): Promise<{ accessToken: string }> {
    if (!raw) throw authError(ErrorCode.INVALID_TOKEN);
    const token = await this.prisma.refreshToken.findFirst({ where: { tokenHash: this.hash(raw) } });
    if (!token) throw authError(ErrorCode.INVALID_TOKEN);
    if (token.revokedAt) throw sessionRevokedError(token.revokeReason);
    if (token.expiresAt.getTime() <= Date.now()) throw authError(ErrorCode.TOKEN_EXPIRED);

    // Đọc không lọc trạng thái để biết vai trò khi từ chối; một câu truy vấn như trước.
    const found = await this.prisma.user.findFirst({ where: { id: token.userId }, include: { role: true } });
    const user = found && !found.isDeleted && found.status === UserStatus.ACTIVE ? found : null;
    if (!user) {
      await this.sessions.revoke(token.sid, SessionRevokeReason.USER_INACTIVE);
      if (found && isStaffRole(found.role.code)) {
        // Lỗi ghi audit không được đổi SESSION_REVOKED thành 500.
        await this.security
          .record([
            {
              type: 'AUTH.REFRESH_DENIED_INACTIVE',
              actorId: found.id,
              actorRoleCode: found.role.code,
              sessionId: token.sid,
              context: ctx,
            },
          ])
          .catch((error: unknown) =>
            this.logger.error(
              'Không ghi được AUTH.REFRESH_DENIED_INACTIVE',
              error instanceof Error ? error.stack : String(error),
            ),
          );
      }
      throw sessionRevokedError(SessionRevokeReason.USER_INACTIVE);
    }
    // RT cố định cho cả phiên: chỉ cấp AT mới và cập nhật lần sử dụng.
    // Không tạo bản ghi, không đổi hash, sid hoặc mốc hết hạn của RT.
    const accessToken = await this.jwt.signAsync({
      sub: user.id,
      role: user.role.code,
      sid: token.sid,
      jti: randomUUID(),
    });
    await this.prisma.refreshToken.updateMany({ where: { id: token.id }, data: { lastUsedAt: new Date() } });
    return { accessToken };
  }

  async logout(sid: string, raw: string | undefined) {
    if (raw) {
      // Chỉ ghi nhận lần sử dụng khi token khớp. Cookie cũ hoặc thuộc phiên khác không được
      // thu hồi phiên khác hay ngăn đăng xuất sid đã được xác thực.
      await this.prisma.refreshToken.updateMany({
        where: { sid, tokenHash: this.hash(raw) },
        data: { lastUsedAt: new Date() },
      });
    }
    await this.sessions.revoke(sid, SessionRevokeReason.LOGOUT);
  }

  /** Các phiên còn sống của chính người gọi: phiên hiện tại trước, rồi theo lần dùng gần nhất. */
  async listSessions(user: JwtUser): Promise<ActiveSession[]> {
    const rows = await this.prisma.refreshToken.findMany({
      where: { userId: user.userId, revokedAt: null, expiresAt: { gt: new Date() } },
      // Chọn cột tường minh: không bao giờ đọc ra `tokenHash`/`id`.
      select: { sid: true, userAgent: true, ip: true, createdAt: true, lastUsedAt: true, expiresAt: true },
    });
    const lastSeen = (row: { lastUsedAt: Date | null; createdAt: Date }) => (row.lastUsedAt ?? row.createdAt).getTime();
    return rows
      .map((row) => ({
        sid: row.sid,
        device: describeUserAgent(row.userAgent),
        userAgent: row.userAgent,
        ip: row.ip,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
        expiresAt: row.expiresAt,
        current: row.sid === user.sid,
      }))
      .sort((a, b) => Number(b.current) - Number(a.current) || lastSeen(b) - lastSeen(a));
  }

  /**
   * Đăng xuất một thiết bị của CHÍNH người gọi. `sid` không thuộc người gọi, đã thu hồi hoặc hết hạn → 404 chung.
   * `sid` là phiên hiện tại thì như đăng xuất (`LOGOUT`, không ghi sự kiện); phiên khác thì `REVOKED_BY_USER` và
   * nhân viên ghi `AUTH.SESSION_REVOKED_BY_USER` cùng transaction
   * (metadata: `revokedSessionId`, `device`, `ip` của phiên bị đăng xuất). Trả `true` nếu đã thu hồi phiên hiện tại.
   * Phiên hiện tại đã bị thu hồi xen giữa (sau AuthzGuard) cũng là 404 — controller tự so `sid === user.sid` để vẫn
   * xoá cookie refresh trong trường hợp đó.
   */
  async revokeSession(user: JwtUser, sid: string, ctx: RequestContext): Promise<boolean> {
    const current = sid === user.sid;
    const record = !current && isStaffRole(user.role);
    await this.transactions.forUser(user.userId, async (tx) => {
      const now = new Date();
      const where = { sid, userId: user.userId, revokedAt: null, expiresAt: { gt: now } };
      // Đọc thiết bị/IP của phiên sắp bị đăng xuất trong cùng transaction (đang giữ khoá theo người dùng) để sự kiện
      // ghi được "đã đăng xuất máy nào" thay vì chỉ mã phiên. Không khớp dòng nào thì updateMany bên dưới vẫn báo 404.
      const target = record ? await tx.refreshToken.findFirst({ where, select: { userAgent: true, ip: true } }) : null;
      const revoked = await tx.refreshToken.updateMany({
        where,
        data: {
          revokedAt: now,
          revokeReason: current ? SessionRevokeReason.LOGOUT : SessionRevokeReason.REVOKED_BY_USER,
        },
      });
      if (!revoked.count) throw sessionNotFoundError();
      if (record) {
        await this.security.record(
          [
            {
              type: 'AUTH.SESSION_REVOKED_BY_USER',
              actorId: user.userId,
              actorRoleCode: user.role,
              sessionId: user.sid,
              context: ctx,
              metadata: {
                revokedSessionId: sid,
                device: describeUserAgent(target?.userAgent),
                ip: target?.ip ?? null,
              },
            },
          ],
          tx,
        );
      }
    });
    return current;
  }

  /** Xoá phiên đã hết hạn hoặc đã thu hồi quá 30 ngày — không đụng phiên còn sống nên không cần khoá. */
  @Cron('0 0 3 * * *')
  async cleanup() {
    const now = new Date();
    const cutoff = new Date(now.getTime() - 30 * 86400000);
    await this.prisma.refreshToken.deleteMany({
      where: { OR: [{ expiresAt: { lt: now } }, { revokedAt: { lt: cutoff } }] },
    });
  }
}
