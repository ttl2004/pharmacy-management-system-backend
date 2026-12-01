import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BranchProductSearchQuery, ResolveBranchProductsBody } from './branch-product-search.dto';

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

describe('ResolveBranchProductsBody', () => {
  it('nhận scope + mảng mã', async () => {
    expect(await check(ResolveBranchProductsBody, { scope: 'chain', codes: ['SP1'] })).toHaveLength(0);
  });
  it('từ chối mảng rỗng, mã không phải chuỗi, mã quá dài, scope lạ', async () => {
    expect(await check(ResolveBranchProductsBody, { scope: 'chain', codes: [] })).not.toHaveLength(0);
    expect(await check(ResolveBranchProductsBody, { scope: 'chain', codes: [1] })).not.toHaveLength(0);
    expect(await check(ResolveBranchProductsBody, { scope: 'chain', codes: ['x'.repeat(51)] })).not.toHaveLength(0);
    expect(await check(ResolveBranchProductsBody, { scope: 'zzz', codes: ['a'] })).not.toHaveLength(0);
  });
});
