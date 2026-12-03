import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { AuthRole } from 'src/common/types/common.enum';
import { ErrorCode } from 'src/common/types/error-code';
import { isInBranchScope, resolveBranchScope } from 'src/modules/feature-auth/permission/branch-scope';
import type { PermissionCode } from 'src/modules/feature-auth/permission/permission.constant';
import { PermissionService } from 'src/modules/feature-auth/permission/permission.service';
import { isStaffRole } from 'src/modules/feature-auth/permission/staff-role';
import { resolveWriteBranch } from 'src/modules/feature-inventory/core/inventory-scope';
import { badRequest } from 'src/modules/feature-inventory/core/inventory.error';
import { mergeApprovals } from './approval-merge';
import { ApprovalTokenPayload, ApprovalTokenSigner } from './approval-token';
import { ApproverAttemptLimiter } from './approver-attempt-limiter';
import type { CreateInteractionApprovalRequest } from './dtos/safety.request';
import { isBlockingWarning, SafetyCheckService } from './safety-check.service';
import { safetyErrors } from './safety.error';
import type { StoredInteractionApproval } from './safety.types';

export const APPROVE_INTERACTION_PERMISSION: PermissionCode = 'order:approve-interaction';
/** Phiếu duyệt dùng được trong 10 phút — đủ để lập đơn và thu tiền ngay tại quầy. */
const APPROVAL_TTL_MS = 10 * 60 * 1000;
/** So bcrypt cả khi không có tài khoản để thời gian phản hồi không lộ username có tồn tại hay không. */
const DUMMY_HASH = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

interface Approver {
  userId: string;
  fullName: string;
}

const APPROVER_SELECT = {
  id: true,
  fullName: true,
  isDeleted: true,
  status: true,
  branchId: true,
  role: { select: { code: true } },
} as const;

/** Thông tin để đối chiếu phiếu duyệt với đơn đang lập/sửa. */
export interface ApprovalContext {
  actorId: string;
  branchId: string;
  productIds: string[];
}

/**
 * Dược sĩ duyệt ngay tại quầy (người đăng nhập có quyền thì chỉ cần lý do, còn lại nhập tài khoản + mật khẩu dược sĩ)
 * → BE kiểm quyền, kiểm lại giỏ hàng, rồi cấp phiếu duyệt có chữ ký cho từng cặp. Nhân viên gửi các phiếu khi lập/sửa
 * đơn; BE gộp thành một bản duyệt lưu vào đơn.
 */
@Injectable()
export class InteractionApprovalService {
  private readonly signer: ApprovalTokenSigner;
  private readonly passwordAttempts = new ApproverAttemptLimiter();

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly safety: SafetyCheckService,
  ) {
    this.signer = new ApprovalTokenSigner(config.getOrThrow<string>('JWT_ACCESS_SECRET'));
  }

  async approve(dto: CreateInteractionApprovalRequest, actor: RequestActor) {
    const branchId = resolveWriteBranch(resolveBranchScope(actor.user), dto.branchId);
    const approver = await this.verifyApprover(dto, actor, branchId);

    const { items, manual } = await this.warningsToApprove(dto);
    const now = Date.now();
    const payload: ApprovalTokenPayload = {
      sellerId: actor.user.userId,
      branchId,
      productIds: sortedUnique(dto.productIds),
      items,
      reason: dto.reason,
      manual,
      approverId: approver.userId,
      approverName: approver.fullName,
      approvedAt: new Date(now).toISOString(),
      expiresAt: now + APPROVAL_TTL_MS,
    };
    return {
      approvalToken: this.signer.sign(payload),
      expiresAt: new Date(payload.expiresAt).toISOString(),
      approver,
      approvalKeys: items.map((item) => item.approvalKey),
      warningIds: items.map((item) => item.warningId),
      manual,
    };
  }

  /** Đọc các phiếu gửi kèm đơn → nội dung lưu vào `orders.interactionOverride`. Sai/hết hạn/lệch → 1805. */
  readTokens(tokens: string[], context: ApprovalContext): StoredInteractionApproval | null {
    // Cặp có hàng đã bị bỏ khỏi đơn thì không ghi vào hoá đơn, nhật ký.
    const inOrder = new Set(context.productIds);
    const payloads = tokens
      .map((token) => this.verifyToken(token, context))
      .map((payload) => ({
        ...payload,
        items: payload.items.filter((item) => item.productIds.every((id) => inOrder.has(id))),
      }))
      .filter((payload) => payload.manual || payload.items.length > 0);
    return payloads.length ? mergeApprovals(payloads, context.actorId) : null;
  }

  private verifyToken(token: string, context: ApprovalContext): ApprovalTokenPayload {
    const payload = this.signer.verify(token);
    if (!payload) throw safetyErrors.approvalInvalid('sai chữ ký');
    if (payload.expiresAt < Date.now()) throw safetyErrors.approvalInvalid('đã hết hạn, nhờ dược sĩ duyệt lại');
    if (payload.sellerId !== context.actorId) throw safetyErrors.approvalInvalid('cấp cho nhân viên khác');
    if (payload.branchId !== context.branchId) throw safetyErrors.approvalInvalid('cấp cho chi nhánh khác');
    // Phiếu theo cặp gắn với `approvalKey` nên giỏ thêm hàng khác vẫn dùng được; phiếu thủ công gắn với đúng giỏ.
    if (payload.manual && !sameList(payload.productIds, sortedUnique(context.productIds))) {
      throw safetyErrors.approvalInvalid('giỏ hàng đã thay đổi sau khi duyệt, nhờ dược sĩ duyệt lại');
    }
    return payload;
  }

  /**
   * Cảnh báo cần duyệt = các cảnh báo đang chặn bán (BE tự kiểm, không tin FE gửi lên), lọc theo `approvalKeys` nếu có.
   * Không tra được dữ liệu tương tác (1611) → duyệt thủ công (dược sĩ xác nhận đã tự kiểm tra).
   */
  private async warningsToApprove(dto: CreateInteractionApprovalRequest) {
    try {
      const result = await this.safety.check(dto.productIds, dto.lines);
      const blocking = result.warnings.filter(isBlockingWarning);
      if (!blocking.length) throw badRequest('Giỏ hàng không có cảnh báo tương tác nghiêm trọng, không cần duyệt');
      const wanted = dto.approvalKeys ? new Set(dto.approvalKeys) : null;
      const selected = wanted ? blocking.filter((warning) => wanted.has(warning.approvalKey)) : blocking;
      if (wanted && selected.length !== wanted.size) {
        throw badRequest('Cảnh báo cần duyệt đã thay đổi, kiểm tra lại giỏ rồi duyệt lại');
      }
      const items = selected.map((w) => ({
        approvalKey: w.approvalKey,
        warningId: w.id,
        summary: w.summary,
        productIds: w.products.map((product) => product.productId),
      }));
      return { items, manual: false };
    } catch (error) {
      if (error instanceof ErrorException && error.errorCode === ErrorCode.INTERACTION_SERVICE_UNAVAILABLE) {
        return { items: [], manual: true };
      }
      throw error;
    }
  }

  /** Tài khoản nhân viên đang hoạt động + có quyền duyệt + phụ trách chi nhánh của đơn. */
  private async verifyApprover(
    dto: CreateInteractionApprovalRequest,
    actor: RequestActor,
    branchId: string,
  ): Promise<Approver> {
    const { username, password } = dto;
    if (!username !== !password) throw badRequest('Nhập đủ tài khoản và mật khẩu của dược sĩ');
    const user =
      username && password
        ? await this.userByCredentials(username, password, actor.user.userId)
        : await this.prisma.user.findUnique({ where: { id: actor.user.userId }, select: APPROVER_SELECT });
    if (!user || user.isDeleted || user.status !== UserStatus.ACTIVE) throw safetyErrors.approverInvalid();

    const role = user.role.code;
    if (!isStaffRole(role)) throw safetyErrors.approverInvalid();
    if (!isInBranchScope(resolveBranchScope({ role, branchId: user.branchId }), branchId)) {
      throw safetyErrors.approverInvalid();
    }
    const allowed =
      role === String(AuthRole.SUPER_ADMIN) ||
      (await this.permissions.getGrantedCodes(role)).has(APPROVE_INTERACTION_PERMISSION);
    if (!allowed) throw safetyErrors.approverInvalid();

    return { userId: user.id, fullName: user.fullName };
  }

  /** Sai tài khoản / mật khẩu → null. */
  private async userByCredentials(username: string, password: string, actorId: string) {
    if (!this.passwordAttempts.begin(actorId)) {
      throw badRequest('Nhập sai tài khoản dược sĩ quá nhiều lần, thử lại sau 1 phút');
    }
    const credentials = await this.prisma.auth.findFirst({
      where: { username, isDeleted: false },
      select: { password: true, user: { select: APPROVER_SELECT } },
    });
    const passwordOk = await bcrypt.compare(password, credentials?.password ?? DUMMY_HASH);
    if (!passwordOk || !credentials?.user) return null;
    this.passwordAttempts.succeed(actorId);
    return credentials.user;
  }
}

function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort();
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
