import { PrismaClient } from '@prisma/client';
import type { PrismaService } from 'src/common/databases/prisma.service';
import { createTestPrisma, resetSchema } from 'src/test-support/db-test';
import { DqgSenderService } from './dqg-sender.service';

/** Chốt quyền gửi trên PostgreSQL thật: một phiếu không được gọi CSDL Dược hai lần cùng lúc. */
describe('DqgSenderService.sendByIds() (db)', () => {
  let prisma: PrismaClient;
  let service: DqgSenderService;
  const submit = jest.fn();
  const oneHourAgo = () => new Date(Date.now() - 3_600_000);
  const accepted = { outcome: 'accepted', transactionId: 'TX-1' };

  beforeAll(async () => {
    prisma = await createTestPrisma();
    service = new DqgSenderService(prisma as unknown as PrismaService, { submit } as never, {} as never, {} as never);
  });
  afterAll(async () => prisma.$disconnect());

  let branchId: string;

  beforeEach(async () => {
    await resetSchema(prisma);
    submit.mockReset();
    const account = await prisma.dqgAccount.create({
      data: { kind: 'CHAIN', username: '0865701903', passwordEnc: Buffer.from('x') },
    });
    branchId = (
      await prisma.branch.create({ data: { code: 'CN01', name: 'Chi nhánh A', phone: '0900000001', address: 'HN' } })
    ).id;
    await prisma.branchDqgConnection.create({
      data: { branchId, accountId: account.id, connectionType: 'CHAIN', practiceLicenseCode: 'GCN-1' },
    });
  });

  /** Phiếu tạo từ 1 giờ trước, tức đã lâu hơn ngưỡng 15 phút của phiếu SENDING bị kẹt. */
  const oldSubmission = (status: 'PENDING' | 'SENDING') =>
    prisma.dqgSubmission.create({
      data: {
        branchId,
        kind: 'STOCK_IN',
        slot: 'L01',
        referenceNumber: 'PN000001',
        payload: { items: [{ batch_no: 'L01', quantity: 1 }] },
        status,
        createdAt: oneHourAgo(),
        updatedAt: oneHourAgo(),
      },
    });

  /** `submit` treo cho tới khi gọi `release()`, để gửi lần hai trong lúc lần đầu chưa xong. */
  const holdFirstSubmit = () => {
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => (started = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    submit.mockImplementationOnce(async () => {
      started();
      await gate;
      return accepted;
    });
    submit.mockResolvedValue(accepted);
    return { entered, release };
  };

  it('phiếu cũ đang được gửi → lượt thứ hai bị chặn, chỉ gọi CSDL Dược một lần', async () => {
    const row = await oldSubmission('PENDING');
    const { entered, release } = holdFirstSubmit();

    const first = service.sendByIds([row.id]);
    await entered;
    const second = await service.sendByIds([row.id]);
    release();

    expect((await first).sentIds).toEqual([row.id]);
    expect(second.sentIds).toEqual([]);
    expect(second.skipped[0].reason).toBe('Phiếu đang được gửi, vui lòng chờ');
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('hai lượt bấm cùng lúc → chỉ một lượt gọi CSDL Dược', async () => {
    const row = await oldSubmission('PENDING');
    submit.mockResolvedValue(accepted);

    const outcomes = await Promise.all([service.sendByIds([row.id]), service.sendByIds([row.id])]);

    expect(outcomes.flatMap((o) => o.sentIds)).toEqual([row.id]);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('phiếu kẹt SENDING quá 15 phút (process chết giữa chừng) → vẫn gửi lại được', async () => {
    const row = await oldSubmission('SENDING');
    submit.mockResolvedValue(accepted);

    const outcome = await service.sendByIds([row.id]);

    expect(outcome.sentIds).toEqual([row.id]);
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
