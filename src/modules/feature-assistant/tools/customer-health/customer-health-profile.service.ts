import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { resolveBranchScope } from '../../../feature-auth/permission/branch-scope';
import { runCustomerTransaction } from '../../../feature-customer/core/customer-transaction';
import { CUSTOMER_AUDIT_ENTITY } from '../../../feature-customer/core/customer.constants';
import { assertCanViewHealth } from '../../../feature-customer/health-record/health-record-access';
import { SafetyCheckService } from '../../../feature-safety/safety-check.service';
import type { ToolTicketCustomer } from '../assistant-tool-ticket.service';
import { type CartLineInput, type CartPastInteraction, pickCartPastInteractions } from './customer-health-interactions';
import {
  type CustomerHealthProfile,
  type DrugDiseaseNote,
  shapeCustomerHealthProfile,
} from './customer-health-shape';
import {
  MAX_PAST_PRODUCTS,
  MAX_PURCHASE_LINES,
  MAX_RECORDS,
  loadCustomerHealthSources,
} from './customer-health-sources';

const DISEASES_PER_PRODUCT = 15;
const DESCRIPTION_MAX = 300;
const NO_INTERACTION_DATA = 'Chưa kiểm được tương tác (dữ liệu tương tác chưa sẵn sàng)';

const CHECK_FAILED = 'Chưa kiểm được tương tác (lỗi tạm thời khi kiểm tra)';

const isInteractionUnavailable = (error: unknown): boolean =>
  error instanceof ErrorException && error.errorCode === ErrorCode.INTERACTION_SERVICE_UNAVAILABLE;

/**
 * Hồ sơ sức khỏe của khách cho công cụ `xem_ho_so_khach` của trợ lý: dữ liệu gốc đã bỏ định danh (nhóm theo "Mua cho")
 * kèm kết quả đã kiểm sẵn với thuốc trong giỏ: tương tác giỏ - đã mua và lưu ý thuốc - bệnh. Chỉ tham khảo, không chặn bán.
 *
 * Quyền riêng tư: nội dung hồ sơ không vào log; nhật ký chỉ ghi id khách, cách truy cập và `surface: AI_ASSISTANT`.
 */
@Injectable()
export class CustomerHealthProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly safety: SafetyCheckService,
  ) {}

  async build(actor: RequestActor, customer: ToolTicketCustomer, cartLines: CartLineInput[]): Promise<CustomerHealthProfile> {
    const scope = resolveBranchScope(actor.user);

    // Kiểm lại quyền theo vé (không tin RAG), đọc dữ liệu gốc và ghi nhật ký xem trong một transaction ngắn.
    const { code, sources } = await runCustomerTransaction(this.prisma, async (tx) => {
      // Vé COUNTER_LOOKUP: SĐT đã khớp ở lượt chat này, chỉ cần khách còn tồn tại. Còn lại kiểm lại như bình thường.
      if (customer.via !== 'COUNTER_LOOKUP') await assertCanViewHealth(tx, actor, customer.customerId);
      const row = await tx.customer.findFirst({
        where: { id: customer.customerId, isDeleted: false },
        select: { code: true },
      });
      if (!row) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Khách hàng không tồn tại' });
      const sources = await loadCustomerHealthSources(tx, customer.customerId);
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'HEALTH_RECORD.VIEWED',
          entityType: CUSTOMER_AUDIT_ENTITY.CUSTOMER,
          entityId: customer.customerId,
          branchIds: scope.kind === 'BRANCH' ? [scope.branchId] : [],
          metadata: { via: customer.via, surface: 'AI_ASSISTANT' },
        },
      ]);
      return { code: row.code, sources };
    });

    const notes: string[] = [];
    if (sources.recordsCapped) notes.push(`Chỉ lấy ${MAX_RECORDS} bản bệnh sử mới nhất`);
    if (sources.purchasesCapped) notes.push(`Chỉ lấy ${MAX_PURCHASE_LINES} dòng thuốc đã mua mới nhất`);
    if (sources.pastProductsCapped) notes.push(`Chỉ kiểm tương tác với ${MAX_PAST_PRODUCTS} thuốc đã mua gần nhất`);

    // Giỏ: bỏ hàng không còn tồn tại (check ném 1602 nếu còn id không tồn tại).
    const products = cartLines.length
      ? await this.prisma.product.findMany({
          where: { id: { in: [...new Set(cartLines.map((l) => l.productId))] }, isDeleted: false },
          select: { id: true, name: true },
        })
      : [];
    const nameById = new Map(products.map((p) => [p.id, p.name]));
    const cart = cartLines.filter((l) => nameById.has(l.productId));
    const cartIds = [...nameById.keys()];

    let drugDrug: CartPastInteraction[] = [];
    let drugDisease: DrugDiseaseNote[] = [];
    if (!cartIds.length) {
      notes.push('Giỏ đang trống, chưa đối chiếu thuốc với hồ sơ');
    } else {
      const pastOnlyIds = sources.pastProducts.map((p) => p.productId).filter((id) => !nameById.has(id));
      try {
        const result = await this.safety.check([...cartIds, ...pastOnlyIds]);
        drugDrug = pickCartPastInteractions(result.warnings, cart, sources.pastProducts);
      } catch (error) {
        // Lỗi phần kiểm an toàn (1611, hàng vừa bị xoá, DB) không được làm mất bệnh sử và thuốc đã mua.
        notes.push(isInteractionUnavailable(error) ? NO_INTERACTION_DATA : CHECK_FAILED);
      }
      try {
        const warnings = await this.safety.drugWarnings(cartIds);
        drugDisease = warnings
          .filter((w) => w.hasData && w.diseases.length)
          .map((w) => ({
            productName: w.name,
            diseases: w.diseases.slice(0, DISEASES_PER_PRODUCT).map((d) => ({
              name: d.diseaseName,
              severity: d.severity,
              description: d.description ? d.description.slice(0, DESCRIPTION_MAX) : null,
            })),
          }));
      } catch (error) {
        const note = isInteractionUnavailable(error) ? NO_INTERACTION_DATA : CHECK_FAILED;
        if (!notes.includes(note)) notes.push(note);
      }
    }

    return shapeCustomerHealthProfile({
      customerCode: code,
      records: sources.records,
      purchases: sources.purchases,
      cart: cart.map((l) => ({ name: nameById.get(l.productId)!, forWhom: l.forWhom?.trim() || null })),
      drugDrug,
      drugDisease,
      notes,
    });
  }
}
