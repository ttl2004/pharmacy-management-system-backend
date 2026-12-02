import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { CustomerGroupRow } from './dtos/customer-group.response';

const withBranch = { branch: { select: { name: true } } } as const;

@Injectable()
export class CustomerGroupRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Nhóm của chi nhánh (`undefined` = mọi chi nhánh), xếp theo chi nhánh rồi tên. */
  findAll(branchId?: string): Promise<CustomerGroupRow[]> {
    return this.prisma.customerGroup.findMany({
      where: { isDeleted: false, ...(branchId ? { branchId } : {}) },
      include: withBranch,
      orderBy: [{ branch: { name: 'asc' } }, { name: 'asc' }, { id: 'asc' }],
    });
  }

  /** Nhóm chưa xoá trong phạm vi chi nhánh (`undefined` = toàn chuỗi). Ngoài phạm vi = không thấy. */
  findInScopeWith(tx: Prisma.TransactionClient, id: string, branchId?: string): Promise<CustomerGroupRow | null> {
    return tx.customerGroup.findFirst({
      where: { id, isDeleted: false, ...(branchId ? { branchId } : {}) },
      include: withBranch,
    });
  }

  async branchExistsWith(tx: Prisma.TransactionClient, branchId: string): Promise<boolean> {
    return (await tx.branch.count({ where: { id: branchId, isDeleted: false } })) > 0;
  }

  async nameTakenWith(tx: Prisma.TransactionClient, branchId: string, name: string, exceptId?: string): Promise<boolean> {
    const where: Prisma.CustomerGroupWhereInput = { branchId, name, ...(exceptId ? { id: { not: exceptId } } : {}) };
    return (await tx.customerGroup.count({ where })) > 0;
  }

  createWith(tx: Prisma.TransactionClient, data: Prisma.CustomerGroupUncheckedCreateInput): Promise<CustomerGroupRow> {
    return tx.customerGroup.create({ data, include: withBranch });
  }

  updateWith(tx: Prisma.TransactionClient, id: string, data: Prisma.CustomerGroupUncheckedUpdateInput): Promise<CustomerGroupRow> {
    return tx.customerGroup.update({ where: { id }, data, include: withBranch });
  }

  /** Đưa mọi khách của nhóm về chưa phân nhóm; trả số khách bị ảnh hưởng. */
  async detachMembersWith(tx: Prisma.TransactionClient, groupId: string): Promise<number> {
    const { count } = await tx.customerBranch.updateMany({ where: { groupId }, data: { groupId: null } });
    return count;
  }

  /** Xoá cứng (không có đơn hay chứng từ nào trỏ tới nhóm); nhật ký giữ theo entityId. */
  async deleteWith(tx: Prisma.TransactionClient, id: string): Promise<void> {
    await tx.customerGroup.delete({ where: { id } });
  }
}
