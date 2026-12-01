import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { normalizeSupportLinks, type SupportLinkInput } from './support-link.rules';

export const SUPPORT_LINKS_AUDIT_ENTITY_ID = '00000000-0000-4000-8000-000000000003';

export interface SupportLinkView {
  id: string;
  label: string;
  url: string;
}

/**
 * Kênh hỗ trợ của trang "Góp ý / Báo lỗi". Lưu cả danh sách một lần (xoá hết rồi ghi lại trong một transaction):
 * danh sách chỉ ≤ 6 dòng nên đơn giản và không để trạng thái dở dang. Mã QR do FE vẽ từ `url`.
 */
@Injectable()
export class SupportLinksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  list(): Promise<SupportLinkView[]> {
    return this.prisma.supportLink.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true, label: true, url: true },
    });
  }

  async replaceAll(items: SupportLinkInput[], actor: RequestActor): Promise<SupportLinkView[]> {
    const next = normalizeSupportLinks(items);
    const before = await this.list();
    await this.prisma.$transaction(async (tx) => {
      await tx.supportLink.deleteMany();
      const now = new Date();
      await tx.supportLink.createMany({
        data: next.map((item, index) => ({ ...item, sortOrder: index, updatedAt: now })),
      });
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'SYSTEM_SETTING.UPDATED',
          entityType: 'system_setting',
          entityId: SUPPORT_LINKS_AUDIT_ENTITY_ID,
          entityLabel: 'Kênh hỗ trợ (QR)',
          branchIds: [],
          before: { links: before.map(({ label, url }) => ({ label, url })) },
          after: { links: next.map(({ label, url }) => ({ label, url })) },
        },
      ]);
    });
    return this.list();
  }
}
