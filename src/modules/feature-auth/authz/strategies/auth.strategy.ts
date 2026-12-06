import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { ErrorCode } from 'src/common/types/error-code';
import { UserRepository } from '../../user/repositories/user.repository';
import { AuthJwtPayload, JwtUser } from '../types/authz.types';
import { AuthConfig } from '../auth.config';
import { SessionStore } from '../session.store';
import { SessionUserResolver } from '../session-user.resolver';
import { authError } from '../auth.error';

@Injectable()
export class AuthzStrategy extends PassportStrategy(Strategy, AUTH_JWT) {
  private readonly sessionUsers: SessionUserResolver;

  constructor(config: AuthConfig, users: UserRepository, sessions: SessionStore) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.secret,
      algorithms: ['HS256'],
    });
    this.sessionUsers = new SessionUserResolver(users, sessions);
  }
  async validate(payload: AuthJwtPayload): Promise<JwtUser> {
    if (
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      typeof payload.sid !== 'string' ||
      !payload.sid ||
      typeof payload.jti !== 'string' ||
      !Number.isFinite(payload.iat) ||
      !Number.isFinite(payload.exp)
    ) {
      throw authError(ErrorCode.INVALID_TOKEN);
    }
    return this.sessionUsers.resolve(payload.sub, payload.sid);
  }
}
