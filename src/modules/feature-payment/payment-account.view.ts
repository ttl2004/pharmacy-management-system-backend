import { PaymentAccount } from '@prisma/client';

/** Dạng cho màn bán hàng: đủ để vẽ QR, không có thông tin webhook. */
export function toActiveAccountView(row: PaymentAccount) {
  const { id, bankCode, bankName, accountNumber, accountHolder, provider, isDefault } = row;
  return { id, bankCode, bankName, accountNumber, accountHolder, provider, isDefault };
}

/** Dạng cho trang Cài đặt: không bao giờ trả khoá hay hash. */
export function toAccountView(row: PaymentAccount) {
  return {
    ...toActiveAccountView(row),
    isActive: row.isActive,
    webhookConfigured: !!row.webhookSecretHash,
    webhookPath: `/webhooks/payment/${row.id}`,
  };
}

/** Ảnh chụp ghi nhật ký: chỉ cờ đã cấu hình khoá. */
export function auditSnapshot(row: PaymentAccount) {
  return {
    bankCode: row.bankCode,
    accountNumber: row.accountNumber,
    accountHolder: row.accountHolder,
    provider: row.provider,
    isDefault: row.isDefault,
    isActive: row.isActive,
    webhookConfigured: !!row.webhookSecretHash,
  };
}
