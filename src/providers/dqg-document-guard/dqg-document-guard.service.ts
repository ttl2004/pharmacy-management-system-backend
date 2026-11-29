import { Injectable } from '@nestjs/common';
import { DqgSubmissionStatus, Prisma, StockRefType } from '@prisma/client';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';

const SENT_STATUSES: DqgSubmissionStatus[] = ['SENDING', 'ACCEPTED', 'COMPLETED'];

/**
 * Chứng từ đã gửi CSDL Dược (API không có huỷ/xoá) thì cấm sửa nội dung kho và huỷ. Gọi trong cùng transaction của thao
 * tác, sau khi đã khoá chứng từ.
 */
@Injectable()
export class DqgDocumentGuard {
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
