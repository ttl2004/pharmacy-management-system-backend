import { Injectable } from '@nestjs/common';
import { CustomerAddress, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';

@Injectable()
export class CustomerAddressRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Địa chỉ của khách, cũ nhất trước (địa chỉ nhập đầu tiên đứng đầu). */
  findByCustomerWith(tx: Prisma.TransactionClient, customerId: string): Promise<CustomerAddress[]> {
    return tx.customerAddress.findMany({
      where: { customerId, isDeleted: false },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  findByIdWith(tx: Prisma.TransactionClient, id: string): Promise<CustomerAddress | null> {
    return tx.customerAddress.findFirst({ where: { id, isDeleted: false } });
  }

  createWith(tx: Prisma.TransactionClient, data: Prisma.CustomerAddressUncheckedCreateInput): Promise<CustomerAddress> {
    return tx.customerAddress.create({ data });
  }

  updateWith(tx: Prisma.TransactionClient, id: string, data: Prisma.CustomerAddressUncheckedUpdateInput): Promise<CustomerAddress> {
    return tx.customerAddress.update({ where: { id }, data });
  }

  /** Xoá cứng: địa chỉ không được đơn hay chứng từ nào tham chiếu. */
  async deleteWith(tx: Prisma.TransactionClient, id: string): Promise<void> {
    await tx.customerAddress.delete({ where: { id } });
  }
}
