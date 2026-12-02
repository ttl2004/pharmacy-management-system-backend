import type { Prisma } from '@prisma/client';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { customerNotFound } from '../core/customer-errors';
import { HEALTH_CONTENT_MAX, HEALTH_FOR_WHOM_MAX } from './health-record.constants';

const consentRequired = () =>
  new ErrorException({
    code: ErrorCode.HEALTH_CONSENT_REQUIRED,
    message: 'Cần khách đồng ý lưu thông tin sức khỏe trước khi khai bệnh sử',
  });

/**
 * Quy tắc đồng ý lưu thông tin sức khỏe, dùng chung cho API khai bệnh sử và đơn POS (task 2.3), chạy trong
 * transaction của người gọi.
 * - Khách thật chưa đồng ý (`healthConsentAt` NULL): bắt buộc `consent === true`, rồi ghi `healthConsentAt = now()` và
 *   `healthConsentBy = người thao tác`. Đã đồng ý rồi thì không làm gì (một lần đồng ý áp cho mọi nhãn "Mua cho").
 * - Đơn khách lẻ (`customerId === null`): bắt buộc `consent === true`, không ghi gì (khi gắn SĐT sẽ chuyển sang khách).
 * Trả `true` khi lần gọi này vừa ghi đồng ý mới (để người gọi đưa vào nhật ký).
 */
export async function recordConsentIfNeeded(
  tx: Prisma.TransactionClient,
  customerId: string | null,
  consent: boolean | undefined,
  actor: RequestActor,
): Promise<boolean> {
  if (customerId === null) {
    if (consent !== true) throw consentRequired();
    return false;
  }
  const customer = await tx.customer.findFirst({
    where: { id: customerId, isDeleted: false },
    select: { healthConsentAt: true },
  });
  if (!customer) throw customerNotFound();
  if (customer.healthConsentAt) return false;
  if (consent !== true) throw consentRequired();

  // `healthConsentAt: null` trong điều kiện: hai request song song chỉ một bên ghi, bên kia giữ nguyên người đồng ý đầu.
  const { count } = await tx.customer.updateMany({
    where: { id: customerId, healthConsentAt: null },
    data: { healthConsentAt: new Date(), healthConsentBy: actor.user.userId },
  });
  return count > 0;
}

export interface InsertHealthRecordInput {
  customerId: string | null;
  orderId: string | null;
  branchId: string;
  forWhom: string;
  content: string;
  createdBy: string;
}

/**
 * Thêm một bản bệnh sử (bảng chỉ thêm). Cắt khoảng trắng, kiểm "Mua cho" 1..50 và nội dung 1..4000 ký tự. KHÔNG ghi
 * nhật ký: người gọi tự ghi (khác nhau giữa API khai riêng và đơn POS).
 */
export async function insertHealthRecord(
  tx: Prisma.TransactionClient,
  input: InsertHealthRecordInput,
): Promise<{ id: string }> {
  const forWhom = input.forWhom.trim();
  const content = input.content.trim();
  if (forWhom.length < 1 || forWhom.length > HEALTH_FOR_WHOM_MAX) {
    throw new ErrorException({
      code: ErrorCode.HTTP_BAD_REQUEST,
      message: `"Mua cho" phải từ 1 đến ${HEALTH_FOR_WHOM_MAX} ký tự`,
    });
  }
  if (content.length < 1 || content.length > HEALTH_CONTENT_MAX) {
    throw new ErrorException({
      code: ErrorCode.HTTP_BAD_REQUEST,
      message: `Nội dung bệnh sử phải từ 1 đến ${HEALTH_CONTENT_MAX} ký tự`,
    });
  }
  return tx.healthRecord.create({
    data: {
      customerId: input.customerId,
      orderId: input.orderId,
      branchId: input.branchId,
      forWhom,
      content,
      createdBy: input.createdBy,
    },
    select: { id: true },
  });
}
