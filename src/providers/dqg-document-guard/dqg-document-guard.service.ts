import { Injectable } from '@nestjs/common';
import { DqgSubmissionStatus, Prisma, StockRefType } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';

const SENT_STATUSES: DqgSubmissionStatus[] = ['SENDING', 'ACCEPTED', 'COMPLETED'];

const FAILED_STATUSES: DqgSubmissionStatus[] = ['REJECTED', 'ERROR', 'FAILED'];

export type DqgSentStatus = 'sent' | 'not_sent';
/** Nhãn thông tin ở màn chứng từ: `pending` = có phiếu chờ gửi, `failed` = có phiếu bị từ chối/lỗi. */
export type DqgSendState = 'pending' | 'failed';

export interface DqgDocSendInfo {
  sent: DqgSentStatus;
  sendState: DqgSendState | null;
}

/**
 * Chứng từ đã gửi CSDL Dược (API không có huỷ/xoá) thì cấm sửa nội dung kho và huỷ. Gọi trong cùng transaction của thao
 * tác, sau khi đã khoá chứng từ.
 */
@Injectable()
export class DqgDocumentGuard {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Trạng thái gửi CSDL Dược của nhiều chứng từ cùng loại (MỘT câu truy vấn). `sent`: `sent` nếu có phiếu SENDING/
   * ACCEPTED/COMPLETED, `not_sent` nếu chỉ có phiếu khác (PENDING/FAILED/REJECTED/ERROR…). `sendState` (một chứng từ
   * có thể nhiều phiếu): `pending` nếu có phiếu PENDING; không thì `failed` nếu có phiếu REJECTED/ERROR/FAILED; không
   * thì null. Chứng từ không có phiếu → không có trong Map.
   */
  async sentStatusOf(refType: StockRefType, refIds: readonly string[]): Promise<Map<string, DqgDocSendInfo>> {
    const result = new Map<string, DqgDocSendInfo>();
    if (refIds.length === 0) return result;
    const rows = await this.prisma.dqgSubmission.findMany({
      where: { refType, refId: { in: [...refIds] } },
      select: { refId: true, status: true },
    });
    for (const row of rows) {
      if (!row.refId) continue;
      const info = result.get(row.refId) ?? { sent: 'not_sent' as DqgSentStatus, sendState: null };
      if (SENT_STATUSES.includes(row.status)) info.sent = 'sent';
      if (row.status === 'PENDING') info.sendState = 'pending';
      else if (FAILED_STATUSES.includes(row.status) && info.sendState !== 'pending') info.sendState = 'failed';
      result.set(row.refId, info);
    }
    return result;
  }

  /** Field thêm vào response chứng từ: `dqgStatus` (null = không có phiếu liên thông), `dqgLocked`, `dqgSendState`. */
  static fieldsOf(info: DqgDocSendInfo | undefined): {
    dqgStatus: DqgSentStatus | null;
    dqgLocked: boolean;
    dqgSendState: DqgSendState | null;
  } {
    return { dqgStatus: info?.sent ?? null, dqgLocked: info?.sent === 'sent', dqgSendState: info?.sendState ?? null };
  }

  /** Gắn `dqgStatus`/`dqgLocked`/`dqgSendState` cho từng phần tử của danh sách (một câu truy vấn). */
  async withFlags<T extends { id: string }>(refType: StockRefType, rows: readonly T[]) {
    const map = await this.sentStatusOf(
      refType,
      rows.map((r) => r.id),
    );
    return rows.map((row) => ({ ...row, ...DqgDocumentGuard.fieldsOf(map.get(row.id)) }));
  }

  /** Gắn `dqgStatus`/`dqgLocked`/`dqgSendState` cho một chứng từ. */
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
