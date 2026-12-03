import { PaymentProvider } from '@prisma/client';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';

/** Giao dịch đã chuẩn hoá từ webhook - phần còn lại của luồng không cần biết nhà cung cấp. */
export interface IncomingBankTxn {
  providerTxnId: string;
  /** Số tài khoản + tài khoản ảo (nếu có) mà nhà cung cấp báo. */
  accountNumbers: string[];
  content: string;
  /** VND, luôn dương; chiều tiền ở `incoming`. */
  amount: bigint;
  incoming: boolean;
  transactedAt: Date;
  raw: unknown;
}

/** Header `Authorization` mỗi nhà cung cấp gửi: SePay `Apikey <khoá>`, Pay2S `Bearer <SecretKey>`. */
const AUTH_SCHEME: Record<Exclude<PaymentProvider, 'MANUAL'>, string> = {
  SEPAY: 'apikey',
  PAY2S: 'bearer',
};

export function readWebhookSecret(provider: PaymentProvider, header: string | undefined): string | null {
  if (provider === PaymentProvider.MANUAL || !header) return null;
  const [scheme, ...rest] = header.trim().split(/\s+/);
  const secret = rest.join(' ');
  return scheme.toLowerCase() === AUTH_SCHEME[provider] && secret ? secret : null;
}

/**
 * SePay gửi một object phẳng. Tài liệu Pay2S mâu thuẫn (`{ transactions: [...] }` và object phẳng) nên nhận cả hai.
 * Payload sai dạng -> 400, không lưu gì.
 */
export function parseProviderPayload(provider: PaymentProvider, body: unknown): IncomingBankTxn[] {
  const wrapped = provider === PaymentProvider.PAY2S ? (body as { transactions?: unknown })?.transactions : undefined;
  const rows = Array.isArray(wrapped) ? wrapped : [body];
  return rows.map(toTxn);
}

function toTxn(row: unknown): IncomingBankTxn {
  const data = (row ?? {}) as Record<string, unknown>;
  const text = (key: string) => {
    const value = data[key];
    return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  };
  const providerTxnId = text('id');
  const direction = text('transferType').toLowerCase();
  const amount = Number(data.transferAmount);
  if (!providerTxnId || providerTxnId.length > 80 || !Number.isSafeInteger(amount) || amount < 0) invalid();
  if (direction !== 'in' && direction !== 'out') invalid();
  return {
    providerTxnId,
    accountNumbers: [text('accountNumber'), text('subAccount'), text('vaNumber')].filter(Boolean),
    content: text('content'),
    amount: BigInt(amount),
    incoming: direction === 'in',
    transactedAt: vietnamTime(text('transactionDate')),
    raw: row,
  };
}

/** `YYYY-MM-DD HH:mm:ss` giờ Việt Nam; thiếu hoặc sai thì lấy giờ nhận. */
function vietnamTime(value: string): Date {
  const parsed = new Date(`${value.replace(' ', 'T')}+07:00`);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function invalid(): never {
  throw new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message: 'Payload webhook không hợp lệ' });
}

/** Mọi mã đơn tại quầy có trong nội dung chuyển khoản (ngân hàng có thể chèn chữ quanh mã). */
export function extractOrderCodes(content: string): string[] {
  return [...new Set(content.toUpperCase().match(/HD\d{6,}/g) ?? [])];
}
