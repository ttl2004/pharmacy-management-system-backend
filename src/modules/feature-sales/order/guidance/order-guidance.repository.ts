import { Injectable } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';

/** Đơn kèm các dòng và cột hướng dẫn - đủ để dựng nháp, kiểm trạng thái và lưu bản duyệt. */
export interface GuidanceOrderRow {
  id: string;
  code: string;
  branchId: string;
  status: OrderStatus;
  guidancePublicToken: string | null;
  guidanceContent: Prisma.JsonValue | null;
  guidanceQrEnabled: boolean;
  items: { id: string; productId: string; productName: string }[];
}

/** Đơn tra theo token công khai. Chỉ chọn cột cần cho trang khách (không giá, không khách). */
export interface PublicGuidanceRow {
  guidanceContent: Prisma.JsonValue | null;
  guidanceQrEnabled: boolean;
  completedAt: Date | null;
  branch: { name: string };
}

const ORDER_SELECT = {
  id: true,
  code: true,
  branchId: true,
  status: true,
  guidancePublicToken: true,
  guidanceContent: true,
  guidanceQrEnabled: true,
  items: {
    where: { isDeleted: false },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, productId: true, productName: true },
  },
} satisfies Prisma.OrderSelect;

@Injectable()
export class OrderGuidanceRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** `scopeWhere` = phạm vi chi nhánh của người gọi (cùng cách `OrderRepository.findDetail`). */
  findOrder(
    id: string,
    scopeWhere: Prisma.OrderWhereInput,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<GuidanceOrderRow | null> {
    return client.order.findFirst({
      where: { AND: [{ id, isDeleted: false }, scopeWhere] },
      select: ORDER_SELECT,
    });
  }

  async saveReviewed(
    tx: Prisma.TransactionClient,
    id: string,
    data: { content: Prisma.InputJsonValue; qrEnabled: boolean; reviewedById: string },
  ): Promise<void> {
    await tx.order.update({
      where: { id },
      data: {
        guidanceContent: data.content,
        guidanceQrEnabled: data.qrEnabled,
        guidanceReviewedAt: new Date(),
        guidanceReviewedById: data.reviewedById,
      },
      select: { id: true },
    });
  }

  /**
   * Gán token chỉ khi đơn chưa có: hai request lưu đầu tiên chạy song song thì đúng một bên ghi được (`count = 1`).
   * Bên còn lại đọc lại token của bên thắng.
   */
  async claimToken(tx: Prisma.TransactionClient, id: string, token: string): Promise<boolean> {
    const result = await tx.order.updateMany({
      where: { id, guidancePublicToken: null },
      data: { guidancePublicToken: token },
    });
    return result.count === 1;
  }

  async readToken(tx: Prisma.TransactionClient, id: string): Promise<string | null> {
    const row = await tx.order.findUnique({ where: { id }, select: { guidancePublicToken: true } });
    return row?.guidancePublicToken ?? null;
  }

  findByToken(token: string): Promise<PublicGuidanceRow | null> {
    return this.prisma.order.findFirst({
      // Đơn đã huỷ (COMPLETED -> CANCELLED khi huỷ hoá đơn đã thu) không còn mở được link cũ.
      where: { guidancePublicToken: token, isDeleted: false, status: OrderStatus.COMPLETED },
      select: {
        guidanceContent: true,
        guidanceQrEnabled: true,
        completedAt: true,
        branch: { select: { name: true } },
      },
    });
  }
}
