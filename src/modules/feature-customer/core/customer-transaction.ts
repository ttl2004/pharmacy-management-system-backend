import type { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/common/databases/prisma.service';
import { CUSTOMER_TX_MAX_WAIT_MS, CUSTOMER_TX_TIMEOUT_MS } from './customer.constants';

/** Transaction ghi khách với hạn chót tường minh (mặc định 5 s của Prisma không đủ qua pooler). */
export function runCustomerTransaction<T>(
  prisma: PrismaService,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(work, { timeout: CUSTOMER_TX_TIMEOUT_MS, maxWait: CUSTOMER_TX_MAX_WAIT_MS });
}
