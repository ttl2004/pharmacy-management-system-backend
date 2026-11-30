import { DqgDocumentGuard } from './dqg-document-guard.service';

function build(rows: { refId: string | null; status: string }[]) {
  const prisma = { dqgSubmission: { findMany: jest.fn().mockResolvedValue(rows) } };
  return new DqgDocumentGuard(prisma as never);
}

describe('DqgDocumentGuard.sentStatusOf() / fieldsOf()', () => {
  it('chỉ PENDING → not_sent + pending, chưa khoá', async () => {
    const map = await build([{ refId: 'd1', status: 'PENDING' }]).sentStatusOf('GOODS_RECEIPT', ['d1']);
    expect(map.get('d1')).toEqual({ sent: 'not_sent', sendState: 'pending' });
    expect(DqgDocumentGuard.fieldsOf(map.get('d1'))).toEqual({
      dqgStatus: 'not_sent',
      dqgLocked: false,
      dqgSendState: 'pending',
    });
  });

  it('REJECTED → failed', async () => {
    const map = await build([{ refId: 'd1', status: 'REJECTED' }]).sentStatusOf('GOODS_RECEIPT', ['d1']);
    expect(map.get('d1')).toEqual({ sent: 'not_sent', sendState: 'failed' });
  });

  it('PENDING + COMPLETED → khoá (sent) và vẫn pending', async () => {
    const map = await build([
      { refId: 'd1', status: 'COMPLETED' },
      { refId: 'd1', status: 'PENDING' },
    ]).sentStatusOf('GOODS_RECEIPT', ['d1']);
    expect(DqgDocumentGuard.fieldsOf(map.get('d1'))).toEqual({
      dqgStatus: 'sent',
      dqgLocked: true,
      dqgSendState: 'pending',
    });
  });

  it('chỉ SKIPPED → not_sent, không nhãn; không có phiếu → null', async () => {
    const map = await build([{ refId: 'd1', status: 'SKIPPED' }]).sentStatusOf('GOODS_RECEIPT', ['d1', 'd2']);
    expect(map.get('d1')).toEqual({ sent: 'not_sent', sendState: null });
    expect(DqgDocumentGuard.fieldsOf(map.get('d2'))).toEqual({ dqgStatus: null, dqgLocked: false, dqgSendState: null });
  });
});
