import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { healthRecordInclude, type HealthRecordRow } from '../dtos/health-record.response';

/** Một nhãn "Mua cho" kèm lần dùng gần nhất. */
export interface ForWhomUsage {
  label: string;
  lastUsedAt: Date;
}

/** Bảng bệnh sử chỉ thêm: không có hàm sửa nội dung hay xoá, chỉ có `invalidateWith` ghi 3 cột "không còn đúng". */
@Injectable()
export class HealthRecordRepository {
  /** Mọi bản của khách (kể cả bản đã đánh dấu), mới nhất trước. */
  findByCustomerWith(tx: Prisma.TransactionClient, customerId: string): Promise<HealthRecordRow[]> {
    return tx.healthRecord.findMany({
      where: { customerId },
      include: healthRecordInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  findByIdWith(tx: Prisma.TransactionClient, id: string): Promise<HealthRecordRow | null> {
    return tx.healthRecord.findUnique({ where: { id }, include: healthRecordInclude });
  }

  /**
   * Đánh dấu "không còn đúng". Điều kiện `invalidatedAt: null` làm việc kiểm và ghi thành một câu lệnh nên hai request
   * song song chỉ một bên thành công. Trả `false` khi bản đã bị đánh dấu trước đó.
   */
  async invalidateWith(
    tx: Prisma.TransactionClient,
    id: string,
    reason: string,
    userId: string,
  ): Promise<boolean> {
    const { count } = await tx.healthRecord.updateMany({
      where: { id, invalidatedAt: null },
      data: { invalidatedAt: new Date(), invalidatedBy: userId, invalidReason: reason },
    });
    return count > 0;
  }

  /** Nhãn đã khai bệnh sử cho khách, kèm lần dùng gần nhất. */
  async recordLabelsWith(tx: Prisma.TransactionClient, customerId: string): Promise<ForWhomUsage[]> {
    const groups = await tx.healthRecord.groupBy({
      by: ['forWhom'],
      where: { customerId },
      _max: { createdAt: true },
    });
    return groups.flatMap((g) => (g._max.createdAt ? [{ label: g.forWhom, lastUsedAt: g._max.createdAt }] : []));
  }

  /** Nhãn "Mua cho" trên dòng đơn của khách (đơn mọi chi nhánh, mọi trạng thái, chưa xoá mềm). */
  async orderLabelsWith(tx: Prisma.TransactionClient, customerId: string): Promise<ForWhomUsage[]> {
    const groups = await tx.orderItem.groupBy({
      by: ['forWhom'],
      where: { forWhom: { not: null }, isDeleted: false, order: { customerId, isDeleted: false } },
      _max: { createdAt: true },
    });
    return groups.flatMap((g) => (g.forWhom && g._max.createdAt ? [{ label: g.forWhom, lastUsedAt: g._max.createdAt }] : []));
  }
}
