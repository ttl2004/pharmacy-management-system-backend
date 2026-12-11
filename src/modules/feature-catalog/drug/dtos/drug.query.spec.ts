import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DrugQuery } from './drug.query';

const check = async (raw: Record<string, unknown>) => {
  const query = plainToInstance(DrugQuery, raw);
  return { query, errors: await validate(query) };
};

describe('DrugQuery — HDSD', () => {
  it('mặc định không có leafletPriority/leafletLevels', async () => {
    const { query, errors } = await check({});
    expect(errors).toHaveLength(0);
    expect(query.leafletPriority).toBeUndefined();
    expect(query.leafletLevels).toBeUndefined();
  });

  it('leafletPriority nhận "true"/"false", chuỗi lạ -> lỗi', async () => {
    expect((await check({ leafletPriority: 'true' })).query.leafletPriority).toBe(true);
    expect((await check({ leafletPriority: 'false' })).query.leafletPriority).toBe(false);
    expect((await check({ leafletPriority: 'yes' })).errors).not.toHaveLength(0);
  });

  it('leafletLevels tách dấu phẩy, bỏ khoảng trắng/trùng', async () => {
    const { query, errors } = await check({ leafletLevels: 'EXTRACTED, ATTACHED,EXTRACTED' });
    expect(errors).toHaveLength(0);
    expect(query.leafletLevels).toEqual(['EXTRACTED', 'ATTACHED']);
  });

  it('leafletLevels trống = tất cả', async () => {
    const { query, errors } = await check({ leafletLevels: '' });
    expect(errors).toHaveLength(0);
    expect(query.leafletLevels).toBeUndefined();
  });

  it('leafletLevels có giá trị sai -> lỗi (400)', async () => {
    expect((await check({ leafletLevels: 'EXTRACTED,FOO' })).errors).not.toHaveLength(0);
    expect((await check({ leafletLevels: 'extracted' })).errors).not.toHaveLength(0);
  });
});
