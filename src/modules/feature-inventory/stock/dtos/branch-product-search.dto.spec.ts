import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BranchProductSearchQuery } from './branch-product-search.dto';

const check = async <T extends object>(cls: new () => T, plain: object) => validate(plainToInstance(cls, plain));

describe('BranchProductSearchQuery', () => {
  it('chỉ cần scope; limit chuỗi được đổi sang số', async () => {
    expect(await check(BranchProductSearchQuery, { scope: 'chain' })).toHaveLength(0);
    const q = plainToInstance(BranchProductSearchQuery, { scope: 'branch-known', q: 'n', limit: '5' });
    expect(await validate(q)).toHaveLength(0);
    expect(q.limit).toBe(5);
  });
  it('từ chối scope lạ, thiếu scope, uuid sai, limit > 100', async () => {
    expect(await check(BranchProductSearchQuery, { scope: 'all' })).not.toHaveLength(0);
    expect(await check(BranchProductSearchQuery, {})).not.toHaveLength(0);
    expect(await check(BranchProductSearchQuery, { scope: 'chain', branchId: 'x' })).not.toHaveLength(0);
    expect(await check(BranchProductSearchQuery, { scope: 'chain', limit: '101' })).not.toHaveLength(0);
  });
});
