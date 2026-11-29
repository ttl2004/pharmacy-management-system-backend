import { Injectable } from '@nestjs/common';
import { DqgSubmissionStatus, Prisma, StockRefType } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';

const SENT_STATUSES: DqgSubmissionStatus[] = ['SENDING', 'ACCEPTED', 'COMPLETED'];

export type DqgSentStatus = 'sent' | 'not_sent';

/**
 * Chứng từ đã gửi CSDL Dược (API không có huỷ/xoá) thì cấm sửa nội dung kho và huỷ. Gọi trong cùng transaction của thao
 * tác, sau khi đã khoá chứng từ.
 */
@Injectable()
export class DqgDocumentGuard {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Trạng thái gửi CSDL Dược của nhiều chứng từ cùng loại (MỘT câu truy vấn): `sent` nếu có phiếu SENDING/ACCEPTED/
   * COMPLETED, `not_sent` nếu chỉ có phiếu khác (PENDING/FAILED/REJECTED/ERROR…). Chứng từ không có phiếu → không có
   * trong Map.
   */
  async sentStatusOf(refType: StockRefType, refIds: readonly string[]): Promise<Map<string, DqgSentStatus>> {
    const result = new Map<string, DqgSentStatus>();
    if (refIds.length === 0) return result;
    const rows = await this.prisma.dqgSubmission.findMany({
      where: { refType, refId: { in: [...refIds] } },
      select: { refId: true, status: true },
    });
    for (const row of rows) {
      if (!row.refId) continue;
      if (SENT_STATUSES.includes(row.status)) result.set(row.refId, 'sent');
      else if (!result.has(row.refId)) result.set(row.refId, 'not_sent');
    }
    return result;
  }

  /** Hai field thêm vào response chứng từ: `dqgStatus` (null = không có phiếu liên thông) và `dqgLocked`. */
  static fieldsOf(status: DqgSentStatus | undefined): { dqgStatus: DqgSentStatus | null; dqgLocked: boolean } {
    return { dqgStatus: status ?? null, dqgLocked: status === 'sent' };
  }

  /** Gắn `dqgStatus`/`dqgLocked` cho từng phần tử của danh sách (một câu truy vấn). */
  async withFlags<T extends { id: string }>(refType: StockRefType, rows: readonly T[]) {
    const map = await this.sentStatusOf(
      refType,
      rows.map((r) => r.id),
    );
    return rows.map((row) => ({ ...row, ...DqgDocumentGuard.fieldsOf(map.get(row.id)) }));
  }

  /** Gắn `dqgStatus`/`dqgLocked` cho một chứng từ. */
  async withFlag<T extends { id: string }>(refType: StockRefType, row: T) {
    const map = await this.sentStatusOf(refType, [row.id]);
    return { ...row, ...DqgDocumentGuard.fieldsOf(map.get(row.id)) };
  }

  async assertNotSent(tx: Prisma.TransactionClient, refType: StockRefType, refId: string): Promise<void> {
    const sent = await tx.dqgSubmission.findFirst({
      where: { refType, refId, status: { in: SENT_STATUSES } },
      select: { id: true },
    });
    if (sent) {
      throw new ErrorException({
        code: ErrorCode.DQG_DOCUMENT_ALREADY_SENT,
        message:
          'Chứng từ đã gửi CSDL Dược, không sửa/huỷ được. Nếu sai, huỷ phiếu trên cổng CSDL Dược hoặc lập chứng từ điều chỉnh (trả hàng, xuất huỷ, kiểm kho…).',
      });
    }
  }
}
