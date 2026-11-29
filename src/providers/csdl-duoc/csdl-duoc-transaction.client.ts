import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { CsdlDuocHttpClient, CsdlDuocHttpError } from './csdl-duoc-http.client';

/** Loại phiếu = đoạn path `/transactions/{loại}`. */
export type CsdlDuocTransactionType = 'stock-in' | 'stock-out' | 'stock-taking';

export interface CsdlDuocTransactionItem {
  drug_id: string;
  unit_id: string;
  /** Kiểm kho: chênh lệch `actual_quantity - system_quantity` (có thể âm). */
  quantity: number;
  batch_no: string;
  /** `YYYY-MM-DD` */
  expiry_date: string;
  /** Tối đa 2 chữ số thập phân. */
  price?: number;
  /** Chỉ stock-taking. */
  system_quantity?: number;
  actual_quantity?: number;
}

/** Body POST giao dịch (QĐ 232 mục 5.4); trường theo loại phiếu là tuỳ chọn. */
export interface CsdlDuocTransactionPayload {
  /** `YYYY-MM-DDTHH:mm:ss` giờ Việt Nam. */
  transaction_date: string;
  /** stock-in / stock-out. */
  reason?: string;
  supplier_id?: string;
  reference_number: string;
  /** Bắt buộc ở mọi phiếu (kể cả cơ sở chính). */
  practice_license_code: string;
  note?: string;
  items: CsdlDuocTransactionItem[];
}

export type CsdlDuocTransactionStatus = 'accepted' | 'processing' | 'completed' | 'rejected' | 'error';

export type CsdlDuocSubmitResult =
  | { outcome: 'accepted'; transactionId: string; status: string }
  /** 4xx (trừ 401/429): dữ liệu sai, không thử lại; `body` là nội dung lỗi nguồn trả. */
  | { outcome: 'invalid'; httpStatus: number; body: unknown };

export interface CsdlDuocStatusResult {
  transactionId: string;
  status: CsdlDuocTransactionStatus;
  messages: string[];
}

const submitSchema = z.object({
  transaction_id: z.union([z.string(), z.number()]).transform(String),
  status: z.string().optional(),
});
const statusSchema = z.object({
  transaction_id: z.union([z.string(), z.number()]).transform(String).optional(),
  // Nguồn viết hoa chữ đầu (Accepted/Completed...): so sánh không phân biệt hoa thường.
  status: z.string().transform((v) => v.toLowerCase()),
  messages: z.array(z.string()).nullable().optional(),
});

/** Gửi phiếu nhập / xuất / kiểm kho lên CSDL Dược và hỏi trạng thái xử lý. */
@Injectable()
export class CsdlDuocTransactionClient {
  constructor(private readonly http: CsdlDuocHttpClient) {}

  /**
   * `POST /transactions/{loại}`. 400 trả `invalid` kèm body lỗi; lỗi tạm thời (mạng, 429, 5xx sau retry, đăng nhập
   * hỏng, JSON hỏng) ném `CsdlDuocHttpError` để bên gọi backoff.
   */
  async submit(
    accountId: string,
    type: CsdlDuocTransactionType,
    payload: CsdlDuocTransactionPayload,
  ): Promise<CsdlDuocSubmitResult> {
    let body: unknown;
    try {
      body = await this.http.request(`transactions/${type}`, { accountId, method: 'POST', json: payload, retries: 2 });
    } catch (error) {
      if (error instanceof CsdlDuocHttpError && error.isClientError) {
        return { outcome: 'invalid', httpStatus: error.status!, body: error.body ?? null };
      }
      throw error;
    }
    const parsed = submitSchema.safeParse(body);
    if (!parsed.success) throw new CsdlDuocHttpError('CSDL Dược không trả transaction_id');
    return { outcome: 'accepted', transactionId: parsed.data.transaction_id, status: parsed.data.status ?? 'accepted' };
  }

  /** `GET /transactions/{loại}/{id}/status`; 404 ném `CsdlDuocHttpError` (`status` = 404). */
  async getStatus(
    accountId: string,
    type: CsdlDuocTransactionType,
    transactionId: string,
  ): Promise<CsdlDuocStatusResult> {
    const body = await this.http.request(`transactions/${type}/${encodeURIComponent(transactionId)}/status`, {
      accountId,
      retries: 2,
    });
    const parsed = statusSchema.safeParse(body);
    if (!parsed.success) throw new CsdlDuocHttpError('CSDL Dược trả trạng thái phiếu sai định dạng');
    return {
      transactionId: parsed.data.transaction_id ?? transactionId,
      status: parsed.data.status as CsdlDuocTransactionStatus,
      messages: parsed.data.messages ?? [],
    };
  }
}
