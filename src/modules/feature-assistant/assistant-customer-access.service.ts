import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthRole } from 'src/common/types/common.enum';
import { PermissionService } from '../feature-auth/permission/permission.service';
import { runCustomerTransaction } from '../feature-customer/core/customer-transaction';
import { assertCanViewHealth } from '../feature-customer/health-record/health-record-access';
import type { HealthViewVia } from '../feature-customer/health-record/health-record.constants';
import type { AssistantCustomerInput } from './dtos/assistant.request';

const HEALTH_READ_PERMISSION = 'health-record:read';

/** Khách đã được phép xem hồ sơ trong lượt chat này. `name` chỉ dùng để BE thay tên trong chữ, không sang AI. */
export interface AssistantCustomerAccess {
  customerId: string;
  code: string;
  name: string;
  via: HealthViewVia;
}

export interface AssistantCustomerResolution {
  access: AssistantCustomerAccess | null;
  /** FE có gửi khách nhưng người hỏi không được xem: AI được báo để nói rõ, câu trả lời vẫn chạy. */
  denied: boolean;
}

/**
 * Kiểm "người đang chat có được xem hồ sơ sức khỏe của khách FE gửi lên không" ở MỖI lượt (không tin FE).
 * Quyền: `health-record:read` + `assertCanViewHealth` (toàn chuỗi / khách của chi nhánh / gõ đúng trọn SĐT tại quầy).
 * Không ghi nhật ký ở đây: nhật ký ghi khi tool thực sự đọc hồ sơ.
 */
@Injectable()
export class AssistantCustomerAccessService {
  private readonly logger = new Logger(AssistantCustomerAccessService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
  ) {}

  async resolve(actor: RequestActor, input?: AssistantCustomerInput): Promise<AssistantCustomerResolution> {
    if (!input) return { access: null, denied: false };
    try {
      if (!(await this.canReadHealth(actor))) return { access: null, denied: true };
      return await runCustomerTransaction(this.prisma, async (tx) => {
        const { via } = await assertCanViewHealth(tx, actor, input.id, input.lookupPhone);
        const customer = await tx.customer.findFirst({
          where: { id: input.id, isDeleted: false },
          select: { code: true, name: true },
        });
        if (!customer) return { access: null, denied: true };
        return { access: { customerId: input.id, code: customer.code, name: customer.name, via }, denied: false };
      });
    } catch (error) {
      // Khách không có / không đủ điều kiện xem: không làm hỏng cả câu hỏi. Chỉ ghi tên lớp lỗi, không ghi dữ liệu.
      this.logger.warn(`Không cho xem hồ sơ khách trong chat: ${error instanceof Error ? error.name : 'unknown'}`);
      return { access: null, denied: true };
    }
  }

  private async canReadHealth(actor: RequestActor): Promise<boolean> {
    if (actor.user.role === AuthRole.SUPER_ADMIN) return true;
    return (await this.permissions.getGrantedCodes(actor.user.role)).has(HEALTH_READ_PERMISSION);
  }
}
