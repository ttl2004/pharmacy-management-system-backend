import { CsdlDuocHttpClient } from './csdl-duoc-http.client';

interface Deferred {
  resolve: (token: string) => void;
}

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
}

/** Mỗi lần gọi `/auth/login` trả một promise treo để test chủ động hoàn tất; `/drugs` trả theo token gửi lên. */
function build() {
  const logins: Deferred[] = [];
  const sentTokens: string[] = [];
  const fetchMock = jest.fn((url: URL, init: RequestInit) => {
    if (String(url).endsWith('/auth/login')) {
      return new Promise<Response>((resolve) => {
        logins.push({ resolve: (token) => resolve(jsonResponse({ access_token: token, expires_in: 3600 })) });
      });
    }
    sentTokens.push((init.headers as Record<string, string>).Authorization);
    return Promise.resolve(jsonResponse({ ok: true }));
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  const prisma = {
    dqgAccount: { findUnique: jest.fn().mockResolvedValue({ username: 'u', passwordEnc: 'enc' }) },
  };
  const crypto = { decrypt: jest.fn().mockReturnValue('pw') };
  const settings = { get: jest.fn().mockResolvedValue({ sourceUrl: 'http://src/v2', syncRps: 1000 }) };
  const client = new CsdlDuocHttpClient(prisma as never, crypto as never, settings as never);
  return { client, logins, sentTokens, prisma };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const originalFetch = global.fetch;
afterAll(() => {
  global.fetch = originalFetch;
});

describe('CsdlDuocHttpClient token', () => {
  it('nhiều request cùng lúc chỉ đăng nhập một lần và cache token', async () => {
    const { client, logins, sentTokens } = build();
    const first = [client.request('drugs', { accountId: 'a' }), client.request('drugs', { accountId: 'a' })];
    await tick();
    expect(logins).toHaveLength(1);
    logins[0].resolve('T1');
    await Promise.all(first);
    await client.request('drugs', { accountId: 'a' });
    expect(logins).toHaveLength(1);
    expect(sentTokens).toEqual(['Bearer T1', 'Bearer T1', 'Bearer T1']);
  });

  it('invalidateToken giữa lúc đăng nhập: token cũ không được cache, request đang chờ lấy lại token mới', async () => {
    const { client, logins, sentTokens } = build();
    const waiting = client.request('drugs', { accountId: 'a' });
    await tick();
    expect(logins).toHaveLength(1);

    client.invalidateToken('a');
    logins[0].resolve('OLD');
    await tick();
    // Request đã nhận token cũ nhưng epoch đổi → đăng nhập lại lần hai.
    expect(logins).toHaveLength(2);
    logins[1].resolve('NEW');
    await waiting;
    expect(sentTokens).toEqual(['Bearer NEW']);

    // Request sau dùng token mới đã cache, không đăng nhập thêm; token cũ không bị cache.
    await client.request('drugs', { accountId: 'a' });
    expect(logins).toHaveLength(2);
    expect(sentTokens).toEqual(['Bearer NEW', 'Bearer NEW']);
  });
});
