import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PriceRowsQuery, SetGeneralPriceRequest } from './price-book-rows.request';

describe('PriceRowsQuery', () => {
  it('page quá lớn bị từ chối, page hợp lệ qua', async () => {
    expect(await validate(plainToInstance(PriceRowsQuery, { page: '10000', pageSize: '100000' }))).toHaveLength(0);
    const errors = await validate(plainToInstance(PriceRowsQuery, { page: '1e300' }));
    expect(errors.map((e) => e.property)).toEqual(['page']);
  });

  it('codes và categoryIds nhận chuỗi nối dấu phẩy; categoryIds phải là uuid', async () => {
    const ok = plainToInstance(PriceRowsQuery, {
      codes: 'A1, B2',
      categoryIds: '11111111-1111-4111-8111-111111111111',
    });
    expect(await validate(ok)).toHaveLength(0);
    expect(ok.codes).toEqual(['A1', 'B2']);
    const bad = await validate(plainToInstance(PriceRowsQuery, { categoryIds: 'abc' }));
    expect(bad.map((e) => e.property)).toEqual(['categoryIds']);
  });
});

describe('SetGeneralPriceRequest — giá tối thiểu 1 đồng', () => {
  const ids = { drugId: '11111111-1111-4111-8111-111111111111', unitId: '22222222-2222-4222-8222-222222222222' };
  const check = async (price: unknown) =>
    (await validate(plainToInstance(SetGeneralPriceRequest, { ...ids, price }))).flatMap((e) =>
      Object.values(e.constraints ?? {}),
    );

  it('0 và -1 bị từ chối, 1 hợp lệ', async () => {
    expect(await check(0)).toContain('Giá tối thiểu là 1 đồng');
    expect(await check(-1)).toContain('Giá tối thiểu là 1 đồng');
    expect(await check(1)).toHaveLength(0);
  });
});
