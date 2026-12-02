import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { UserThrottlerGuard } from 'src/common/guards/user-throttler.guard';
import { AuthzGuard } from './guards/auth.guard';
import { AuthzController } from './authz.controller';

describe('POST /auth/change-password — giới hạn số lần thử (L5)', () => {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- chỉ đọc metadata của decorator, không gọi hàm
  const handler = AuthzController.prototype.changePassword;

  it('throttle theo NGƯỜI DÙNG, đặt sau AuthzGuard', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[];
    expect(guards).toEqual([AuthzGuard, UserThrottlerGuard]);
  });

  it('tối đa 5 lần mỗi phút', () => {
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(5);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
  });
});

describe('GET /auth/sessions, DELETE /auth/sessions/:sid — throttle theo người dùng', () => {
  /* eslint-disable @typescript-eslint/unbound-method -- chỉ đọc metadata của decorator, không gọi hàm */
  const list = AuthzController.prototype.listSessions;
  const revoke = AuthzController.prototype.revokeSession;
  /* eslint-enable @typescript-eslint/unbound-method */

  it('UserThrottlerGuard đặt sau AuthzGuard', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, list)).toEqual([AuthzGuard, UserThrottlerGuard]);
    expect(Reflect.getMetadata(GUARDS_METADATA, revoke)).toEqual([AuthzGuard, UserThrottlerGuard]);
  });

  it('GET tối đa 30 lần/phút, DELETE tối đa 10 lần/phút', () => {
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', list)).toBe(30);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', list)).toBe(60_000);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', revoke)).toBe(10);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', revoke)).toBe(60_000);
  });
});
