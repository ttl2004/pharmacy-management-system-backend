import { DqgTransactionService } from './dqg-transaction.service';

type Row = { id: string; refType: string | null; refId: string | null };

function build(data: { receipts?: object[]; adjustments?: object[]; orders?: object[]; transfers?: object[] }) {
  const find = (rows: object[] = []) => ({ findMany: jest.fn().mockResolvedValue(rows) });
  const prisma = {
    order: find(data.orders),
    goodsReceipt: find(data.receipts),
    stockAdjustment: find(data.adjustments),
    stockTransfer: find(data.transfers),
  };
  const service = new DqgTransactionService(prisma as never, {} as never, {} as never);
  const docLinksOf = (rows: Row[]) =>
    (service as unknown as { docLinksOf: (r: Row[]) => Promise<Map<string, Record<string, unknown>>> }).docLinksOf(
      rows,
    );
  return { prisma, docLinksOf };
}

describe('DqgTransactionService.docLinksOf()', () => {
  it('mỗi loại điều chỉnh ra đúng màn hình', async () => {
    const types = {
      STOCK_TAKE: 'stock_count',
      DISPOSE: 'disposal',
      RETURN_TO_SUPPLIER: 'purchase_return',
      OTHER: 'internal_use',
    };
    const entries = Object.entries(types);
    const { docLinksOf } = build({
      adjustments: entries.map(([type], i) => ({
        id: `a${i}`,
        code: `ĐC${i}`,
        type,
        documentDate: new Date('2026-11-10T05:00:00Z'),
      })),
    });
    const rows = entries.map((_, i) => ({ id: `s${i}`, refType: 'STOCK_ADJUSTMENT', refId: `a${i}` }));
    const links = await docLinksOf(rows);
    entries.forEach(([, screen], i) => expect(links.get(`s${i}`)).toMatchObject({ screen, id: `a${i}` }));
  });

  it('tồn đầu / refId null không có link và không truy vấn', async () => {
    const { docLinksOf, prisma } = build({});
    const links = await docLinksOf([
      { id: 's1', refType: 'OPENING_STOCK', refId: 'x' },
      { id: 's2', refType: 'GOODS_RECEIPT', refId: null },
    ]);
    expect(links.size).toBe(0);
    expect(prisma.goodsReceipt.findMany).not.toHaveBeenCalled();
  });

  it('phiếu nhập dùng receivedAt, null thì lùi về createdAt', async () => {
    const { docLinksOf } = build({
      receipts: [
        {
          id: 'r1',
          code: 'PN1',
          createdAt: new Date('2026-11-20T05:00:00Z'),
          receivedAt: new Date('2026-11-10T05:00:00Z'),
        },
        { id: 'r2', code: 'PN2', createdAt: new Date('2026-11-20T05:00:00Z'), receivedAt: null },
      ],
    });
    const links = await docLinksOf([
      { id: 's1', refType: 'GOODS_RECEIPT', refId: 'r1' },
      { id: 's2', refType: 'GOODS_RECEIPT', refId: 'r2' },
    ]);
    expect(links.get('s1')).toMatchObject({ screen: 'goods_receipt', date: '2026-11-10' });
    expect(links.get('s2')).toMatchObject({ date: '2026-11-20' });
  });
});
