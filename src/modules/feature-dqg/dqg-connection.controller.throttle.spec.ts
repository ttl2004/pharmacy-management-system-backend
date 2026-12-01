import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { UserThrottlerGuard } from 'src/common/guards/user-throttler.guard';
import { DqgConnectionController } from './dqg-connection.controller';

describe('DqgConnectionController — giới hạn số lần gọi lên CSDL Dược', () => {
  /* eslint-disable @typescript-eslint/unbound-method -- chỉ đọc metadata của decorator, không gọi hàm */
  const cases: [string, (...args: never[]) => unknown, number][] = [
    ['PUT chain-account', DqgConnectionController.prototype.changeChainAccount, 10],
    ['POST chain-account/test', DqgConnectionController.prototype.testChainAccount, 5],
  ];
  /* eslint-enable @typescript-eslint/unbound-method */

  it.each(cases)('%s: throttle theo người dùng + giới hạn', (_name, handler, limit) => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[];
    expect(guards).toEqual([UserThrottlerGuard]);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(limit);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
  });
});
