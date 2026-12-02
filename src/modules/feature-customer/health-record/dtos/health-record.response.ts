import type { Prisma } from '@prisma/client';

/** Quan hệ cần để dựng DTO: tên chi nhánh khai báo, tên người khai và người đánh dấu. */
export const healthRecordInclude = {
  branch: { select: { name: true } },
  createdByUser: { select: { fullName: true } },
  invalidatedByUser: { select: { fullName: true } },
} satisfies Prisma.HealthRecordInclude;

export type HealthRecordRow = Prisma.HealthRecordGetPayload<{ include: typeof healthRecordInclude }>;

export interface HealthRecordDto {
  id: string;
  forWhom: string;
  content: string;
  createdAt: string;
  branchId: string;
  branchName: string;
  /** Rỗng khi người khai không còn. */
  createdByName: string;
  /** Đơn khai kèm; null khi khai riêng ở màn khách. */
  orderId: string | null;
  invalidated: boolean;
  invalidatedAt: string | null;
  invalidReason: string | null;
  invalidatedByName: string | null;
}

/**
 * Kết quả của "đánh dấu không còn đúng": endpoint này chỉ cần quyền `health-record:invalidate` và không ghi VIEWED,
 * nên không trả nội dung bệnh sử. `content` giữ khoá nhưng để rỗng vì FE đang parse bắt buộc chuỗi.
 */
export function toInvalidatedHealthRecordDto(row: HealthRecordRow): HealthRecordDto {
  return { ...toHealthRecordDto(row), content: '' };
}

export function toHealthRecordDto(row: HealthRecordRow): HealthRecordDto {
  return {
    id: row.id,
    forWhom: row.forWhom,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
    branchId: row.branchId,
    branchName: row.branch.name,
    createdByName: row.createdByUser?.fullName ?? '',
    orderId: row.orderId,
    invalidated: row.invalidatedAt !== null,
    invalidatedAt: row.invalidatedAt?.toISOString() ?? null,
    invalidReason: row.invalidReason,
    invalidatedByName: row.invalidatedByUser?.fullName ?? null,
  };
}
