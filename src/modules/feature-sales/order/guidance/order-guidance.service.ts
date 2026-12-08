import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { OrderStatus, type Prisma } from '@prisma/client';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { resolveBranchScope } from 'src/modules/feature-auth/permission/branch-scope';
import { branchWhere } from 'src/modules/feature-inventory/core/inventory-scope';
import { InventoryTransactions } from 'src/modules/feature-inventory/core/inventory-transactions';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { orderErrors } from '../../core/sales.error';
import type { SaveOrderGuidanceRequest } from '../dtos/order-guidance.request';
import { orderAudit } from '../order.service';
import { OrderGuidanceDraftBuilder } from './order-guidance-draft.builder';
import { type GuidanceOrderRow, OrderGuidanceRepository } from './order-guidance.repository';
import { toPublicView, type PublicGuidanceView } from './order-guidance-public-view';
import { buildStoredContent } from './order-guidance-stored-content';
import type { GuidanceContent } from './order-guidance.types';

export interface OrderGuidanceState {
  content: GuidanceContent;
  qrEnabled: boolean;
  publicToken: string | null;
  /** true = đã có bản nhân viên duyệt; false = nháp dựng mới từ dữ liệu thuốc (chưa lưu). */
  reviewed: boolean;
}

/**
 * PHA-101: hướng dẫn dùng thuốc in kèm QR trên hoá đơn. Nháp dựng từ dữ liệu thuốc, nhân viên duyệt rồi lưu vào đơn;
 * trang công khai đọc đúng bản đã lưu theo token.
 */
@Injectable()
export class OrderGuidanceService {
  constructor(
    private readonly repository: OrderGuidanceRepository,
    private readonly draftBuilder: OrderGuidanceDraftBuilder,
    private readonly transactions: InventoryTransactions,
    private readonly audit: AuditLogService,
  ) {}

  /** Bản đã duyệt nếu có, ngược lại nháp mới dựng (không lưu). Chỉ đơn đã thu tiền (COMPLETED). */
  async getForOrder(id: string, actor: RequestActor): Promise<OrderGuidanceState> {
    const order = await this.repository.findOrder(id, branchWhere(resolveBranchScope(actor.user)));
    assertCompleted(order);

    if (order.guidanceContent) {
      return {
        content: order.guidanceContent as unknown as GuidanceContent,
        qrEnabled: order.guidanceQrEnabled,
        publicToken: order.guidancePublicToken,
        reviewed: true,
      };
    }
    const content = await this.draftBuilder.build(
      order.items.map((item) => ({ orderItemId: item.id, productId: item.productId, productName: item.productName })),
    );
    return { content, qrEnabled: false, publicToken: null, reviewed: false };
  }

  /** Lưu bản duyệt, sinh token ở lần bật QR đầu tiên và giữ nguyên token từ đó về sau (QR đã in vẫn dùng được). */
  async save(
    id: string,
    dto: SaveOrderGuidanceRequest,
    actor: RequestActor,
  ): Promise<{ publicToken: string | null; qrEnabled: boolean }> {
    const scope = branchWhere(resolveBranchScope(actor.user));
    return this.transactions.run(async ({ tx }) => {
      const order = await this.repository.findOrder(id, scope, tx);
      assertCompleted(order);

      const { content, editedCount, hiddenCount } = buildStoredContent(dto.content, order.items);
      await this.repository.saveReviewed(tx, id, {
        content: content as unknown as Prisma.InputJsonValue,
        qrEnabled: dto.qrEnabled,
        reviewedById: actor.user.userId,
      });
      const publicToken = dto.qrEnabled ? await this.ensureToken(tx, order) : order.guidancePublicToken;

      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'ORDER.GUIDANCE_REVIEWED',
          ...orderAudit(order),
          // Chỉ đếm, không ghi nội dung hướng dẫn.
          metadata: { editedCount, hiddenCount, qrEnabled: dto.qrEnabled, itemCount: content.items.length },
        },
      ]);
      return { publicToken: dto.qrEnabled ? publicToken : null, qrEnabled: dto.qrEnabled };
    });
  }

  /** Trang khách: token lạ, QR đã tắt, hoặc chưa có bản duyệt đều trả cùng một lỗi (không cho dò token). */
  async getPublic(token: string): Promise<PublicGuidanceView> {
    const row = await this.repository.findByToken(token);
    if (!row || !row.guidanceQrEnabled || !row.guidanceContent) throw orderErrors.notFound();
    return toPublicView(row.guidanceContent as unknown as GuidanceContent, {
      branchName: row.branch.name,
      soldAt: row.completedAt,
    });
  }

  private async ensureToken(tx: Prisma.TransactionClient, order: GuidanceOrderRow): Promise<string> {
    if (order.guidancePublicToken) return order.guidancePublicToken;
    const candidate = randomUUID();
    if (await this.repository.claimToken(tx, order.id, candidate)) return candidate;
    // Request song song đã gán token trước: dùng token của bên đó.
    const existing = await this.repository.readToken(tx, order.id);
    // Không có token nào trong DB thì không được in QR trỏ vào link chết: rollback cả lần lưu.
    if (!existing) throw orderErrors.wrongState();
    return existing;
  }
}

function assertCompleted(order: GuidanceOrderRow | null): asserts order is GuidanceOrderRow {
  if (!order) throw orderErrors.notFound();
  if (order.status !== OrderStatus.COMPLETED) throw orderErrors.wrongState(order.status);
}
