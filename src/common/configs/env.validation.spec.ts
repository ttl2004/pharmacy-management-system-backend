import { productionEnvWarnings, validateEnv } from './env.validation';

const base = {
  DATABASE_URL: 'postgresql://u:p@h:5432/db',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  DQG_SECRET_KEY: '0'.repeat(64),
};

describe('validateEnv', () => {
  it('biến optional để trống trong .env.example không làm chết ứng dụng', () => {
    // `dotenv` nạp dòng `SUPER_ADMIN_GENDER=` thành chuỗi rỗng, mà `.optional()` chỉ bỏ qua
    // `undefined` — nên nếu không chuẩn hoá, người dựng máy mới theo README sẽ không khởi động được.
    expect(() => validateEnv({ ...base, SUPER_ADMIN_GENDER: '', SUPER_ADMIN_DATE_OF_BIRTH: '' })).not.toThrow();
  });

  it('giá trị rỗng được coi như không khai báo, không phải chuỗi rỗng', () => {
    const env = validateEnv({ ...base, SUPER_ADMIN_GENDER: '', SUPER_ADMIN_DATE_OF_BIRTH: '' });
    expect(env.SUPER_ADMIN_GENDER).toBeUndefined();
    expect(env.SUPER_ADMIN_DATE_OF_BIRTH).toBeUndefined();
  });

  it('giá trị sai vẫn bị từ chối', () => {
    expect(() => validateEnv({ ...base, SUPER_ADMIN_GENDER: 'male' })).toThrow(/SUPER_ADMIN_GENDER/);
  });

  it('biến bắt buộc để trống vẫn bị từ chối', () => {
    expect(() => validateEnv({ ...base, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });

  it('CORS_ORIGINS: tách theo dấu phẩy, bỏ khoảng trắng; để trống là danh sách rỗng', () => {
    expect(validateEnv({ ...base, CORS_ORIGINS: ' http://localhost:5173 , https://app.vn ' }).CORS_ORIGINS).toEqual([
      'http://localhost:5173',
      'https://app.vn',
    ]);
    expect(validateEnv({ ...base, CORS_ORIGINS: '' }).CORS_ORIGINS).toEqual([]);
  });

  it('CORS_ORIGINS sai dạng (thiếu giao thức, có / cuối, dấu *) bị từ chối', () => {
    for (const value of ['localhost:5173', 'https://app.vn/', '*']) {
      expect(() => validateEnv({ ...base, CORS_ORIGINS: value })).toThrow(/CORS_ORIGINS/);
    }
  });

  it('ô có giá trị mặc định nhận mặc định khi để trống', () => {
    const env = validateEnv({ ...base, SUPER_ADMIN_FULL_NAME: '' });
    expect(env.SUPER_ADMIN_FULL_NAME).toBe('Super Admin');
  });

  describe('TRUST_PROXY', () => {
    it('mặc định 0', () => {
      expect(validateEnv(base).TRUST_PROXY).toBe(0);
    });

    it("nhận '1' thành số 1", () => {
      expect(validateEnv({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    });

    it("'9' bị từ chối (tối đa 5)", () => {
      expect(() => validateEnv({ ...base, TRUST_PROXY: '9' })).toThrow(/TRUST_PROXY/);
    });
  });

  it('đối soát doanh thu: mặc định bật, cron 00:15; cron sai bị từ chối; false được hiểu là tắt', () => {
    const env = validateEnv({ ...base });
    expect(env.REPORT_RECONCILE_ENABLED).toBe('true');
    expect(env.REPORT_RECONCILE_CRON).toBe('15 0 * * *');
    expect(validateEnv({ ...base, REPORT_RECONCILE_ENABLED: 'false' }).REPORT_RECONCILE_ENABLED).toBe('false');
    expect(() => validateEnv({ ...base, REPORT_RECONCILE_CRON: 'không phải cron' })).toThrow(/REPORT_RECONCILE_CRON/);
  });
});

describe('NODE_ENV (L1)', () => {
  it('mặc định production (không khai báo = coi như chạy thật, tắt Swagger)', () => {
    expect(validateEnv({ ...base }).NODE_ENV).toBe('production');
    expect(validateEnv({ ...base, NODE_ENV: 'development' }).NODE_ENV).toBe('development');
    expect(() => validateEnv({ ...base, NODE_ENV: 'dev' })).toThrow(/NODE_ENV/);
  });
});

describe('productionEnvWarnings', () => {
  it('production thiếu COOKIE_SECURE và TRUST_PROXY → 2 cảnh báo', () => {
    const warnings = productionEnvWarnings({ NODE_ENV: 'production', COOKIE_SECURE: 'false', TRUST_PROXY: 0 });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/COOKIE_SECURE/);
    expect(warnings[1]).toMatch(/TRUST_PROXY/);
  });

  it('production cấu hình đủ → không cảnh báo', () => {
    expect(productionEnvWarnings({ NODE_ENV: 'production', COOKIE_SECURE: 'true', TRUST_PROXY: 1 })).toEqual([]);
  });

  it('không phải production → không cảnh báo', () => {
    expect(productionEnvWarnings({ NODE_ENV: 'development', COOKIE_SECURE: 'false', TRUST_PROXY: 0 })).toEqual([]);
  });
});
