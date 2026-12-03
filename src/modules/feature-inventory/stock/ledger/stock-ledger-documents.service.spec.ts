import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthRole } from 'src/common/types/common.enum';
import { ErrorCode } from 'src/common/types/error-code';
import { decodeLedgerCursor } from './ledger-cursor';
import type { LedgerGroupRow } from './stock-ledger-documents.repository';
import { StockLedgerDocumentsService } from './stock-ledger-documents.service';

const B0 = '11111111-1111-4111-8111-111111111111';
const B1 = '22222222-2222-4222-8222-222222222222';
const DOC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const actor = (role: AuthRole, branchId: string | null): RequestActor =>
  ({ user: { userId: 'u', sid: 's', email: null, role, branchId, roleLevel: 60 } }) as unknown as RequestActor;
const ADMIN = actor(AuthRole.ADMIN, null);
const STAFF_B1 = actor(AuthRole.SALES_STAFF, B1);

const group = (i: number, extra: Partial<LedgerGroupRow> = {}): LedgerGroupRow => ({
  branchId: B0,
  refType: 'GOODS_RECEIPT',
  refId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  type: 'IMPORT',
  at: new Date(Date.UTC(2026, 11, 3, 0, 0, 60 - i)),
  itemCount: 2,
  totalQuantity: 10,
  totalValue: 5000,
  createdBy: null,
  key: `${B0}|GOODS_RECEIPT|00000000-0000-4000-8000-${String(i).padStart(12, '0')}|IMPORT`,
  ...extra,
});

function build(opts: { granted?: string[]; groups?: LedgerGroupRow[] } = {}) {
  const repository = {
    findGroupPage: jest.fn().mockResolvedValue(opts.groups ?? []),
    findDocRefs: jest.fn().mockResolvedValue(new Map()),
    findBranches: jest.fn().mockResolvedValue(new Map([[B0, { id: B0, code: 'CN01', name: 'Chi nhánh 1' }]])),
    findUserNames: jest.fn().mockResolvedValue(new Map()),
    countTakeItems: jest.fn().mockResolvedValue(new Map()),
    findSubmissions: jest.fn().mockResolvedValue([]),
    findConnections: jest.fn().mockResolvedValue(new Map()),
    findDocMovements: jest.fn().mockResolvedValue([]),
    findDocSubmissions: jest.fn().mockResolvedValue([]),
    findTransferFromBranch: jest.fn().mockResolvedValue(null),
    findAdjustmentWithItems: jest.fn().mockResolvedValue(null),
  };
  const permissions = {
    getGrantedCodes: jest.fn().mockResolvedValue(new Set(opts.granted ?? ['goods-receipt:create'])),
  };
  return { service: new StockLedgerDocumentsService(repository as never, permissions as never), repository };
}

describe('StockLedgerDocumentsService.list', () => {
  it('xin limit + 1 dòng; dư dòng thì cắt về limit và trả nextCursor trỏ vào nhóm cuối của trang', async () => {
    const groups = [group(1), group(2), group(3)];
    const { service, repository } = build({ groups });
    const page = await service.list({ limit: 2 } as never, ADMIN);
    expect((repository.findGroupPage.mock.calls[0] as unknown[])[0]).toMatchObject({ take: 3 });
    expect(page.items.map((i) => i.key)).toEqual([groups[0].key, groups[1].key]);
    expect(decodeLedgerCursor(page.nextCursor!)).toEqual({ at: groups[1].at, key: groups[1].key });
  });

  it('hết dữ liệu → nextCursor null; trang rỗng không gọi tra cứu phụ', async () => {
    const { service, repository } = build({ groups: [group(1)] });
    expect((await service.list({ limit: 2 } as never, ADMIN)).nextCursor).toBeNull();
    const empty = build();
    expect((await empty.service.list({ limit: 2 } as never, ADMIN)).items).toEqual([]);
    expect(empty.repository.findDocRefs).not.toHaveBeenCalled();
    expect(repository.findDocRefs).toHaveBeenCalledTimes(1);
  });

  it('chuyển bộ lọc: ADJUST cũ → cả hai loại tách; ngày VN → khoảng UTC; cursor được giải mã', async () => {
    const { service, repository } = build();
    await service.list({ limit: 20, type: 'ADJUST', fromDate: '2026-12-03', toDate: '2026-12-03' } as never, ADMIN);
    expect((repository.findGroupPage.mock.calls[0] as unknown[])[0]).toMatchObject({
      types: ['STOCK_TAKE', 'INTERNAL_USE'],
      from: new Date('2026-12-02T17:00:00.000Z'),
      toExclusive: new Date('2026-12-03T17:00:00.000Z'),
    });
    await expect(service.list({ limit: 20, cursor: 'rác' } as never, ADMIN)).rejects.toThrow('cursor không hợp lệ');
  });

  it('nhân viên chi nhánh: tự ép về chi nhánh mình, lọc chi nhánh khác → 1506', async () => {
    const { service, repository } = build();
    await service.list({ limit: 20 } as never, STAFF_B1);
    expect((repository.findGroupPage.mock.calls[0] as unknown[])[0]).toMatchObject({ branchId: B1 });
    await expect(service.list({ limit: 20, branchId: B0 } as never, STAFF_B1)).rejects.toMatchObject({
      response: { code: ErrorCode.BRANCH_ACCESS_DENIED },
    });
  });

  it('giá trị theo quyền giá vốn: có quyền thấy, không có → null', async () => {
    const shown = await build({ groups: [group(1)] }).service.list({ limit: 20 } as never, ADMIN);
    expect(shown.items[0].totalValue).toBe(5000);
    const hidden = await build({ granted: ['stock:read'], groups: [group(1)] }).service.list(
      { limit: 20 } as never,
      ADMIN,
    );
    expect(hidden.items[0].totalValue).toBeNull();
  });

  it('số mặt hàng kiểm kho lấy từ dòng phiếu (đủ cả dòng khớp), trừ khi lọc theo một hàng', async () => {
    const take = group(1, { refType: 'STOCK_ADJUSTMENT', type: 'STOCK_TAKE', refId: DOC, itemCount: 1 });
    const a = build({ groups: [take] });
    a.repository.countTakeItems.mockResolvedValue(new Map([[DOC, 5]]));
    expect((await a.service.list({ limit: 20 } as never, ADMIN)).items[0].itemCount).toBe(5);
    const b = build({ groups: [take] });
    b.repository.countTakeItems.mockImplementation((ids: string[]) =>
      Promise.resolve(new Map(ids.map((id) => [id, 5]))),
    );
    expect((await b.service.list({ limit: 20, productId: DOC } as never, ADMIN)).items[0].itemCount).toBe(1);
    expect(b.repository.countTakeItems).toHaveBeenCalledWith([]);
  });

  it('lọc ngày: số mặt hàng kiểm kho vẫn đếm đủ dòng phiếu', async () => {
    const take = group(1, { refType: 'STOCK_ADJUSTMENT', type: 'STOCK_TAKE', refId: DOC, itemCount: 1 });
    const { service, repository } = build({ groups: [take] });
    repository.countTakeItems.mockImplementation((ids: string[]) => Promise.resolve(new Map(ids.map((id) => [id, 5]))));
    const page = await service.list({ limit: 20, fromDate: '2026-12-03' } as never, ADMIN);
    expect(page.items[0].itemCount).toBe(5);
    expect(repository.countTakeItems).toHaveBeenCalledWith([DOC]);
  });

  it('document.cancelled/cancelledAt lấy từ chứng từ gốc; thiếu chứng từ → false/null', async () => {
    const a = group(1);
    const b = group(2);
    const { service, repository } = build({ groups: [a, b] });
    repository.findDocRefs.mockResolvedValue(
      new Map([
        [
          `GOODS_RECEIPT:${a.refId}`,
          {
            code: 'PN1',
            screen: 'goods_receipt',
            date: '2026-12-03',
            cancelled: true,
            cancelledAt: '2026-12-03T01:00:00.000Z',
          },
        ],
      ]),
    );
    const items = (await service.list({ limit: 20 } as never, ADMIN)).items;
    expect(items[0].document).toMatchObject({ cancelled: true, cancelledAt: '2026-12-03T01:00:00.000Z' });
    expect(items[1].document).toMatchObject({ cancelled: false, cancelledAt: null });
  });

  it('tra cứu phụ mỗi loại đúng 1 lần cho cả trang (không N+1)', async () => {
    const { service, repository } = build({ groups: [group(1), group(2), group(3)] });
    await service.list({ limit: 20 } as never, ADMIN);
    for (const fn of [
      repository.findDocRefs,
      repository.findBranches,
      repository.findUserNames,
      repository.findSubmissions,
    ]) {
      expect(fn).toHaveBeenCalledTimes(1);
    }
  });

  it('dòng trả về: nhãn chứng từ, màn đích, trạng thái liên thông', async () => {
    const g = group(1);
    const { service, repository } = build({ groups: [g] });
    repository.findDocRefs.mockResolvedValue(
      new Map([[`GOODS_RECEIPT:${g.refId}`, { code: 'PN000005', screen: 'goods_receipt', date: '2026-12-03' }]]),
    );
    repository.findConnections.mockResolvedValue(
      new Map([[B0, { connectedAt: new Date('2026-01-01T00:00:00Z'), disconnectedAt: null }]]),
    );
    repository.findSubmissions.mockResolvedValue([
      { branchId: B0, refType: 'GOODS_RECEIPT', refId: g.refId, slot: 'IMPORT', status: 'COMPLETED', dirty: false },
    ]);
    const [row] = (await service.list({ limit: 20 } as never, ADMIN)).items;
    expect(row).toMatchObject({
      type: 'IMPORT',
      typeLabel: 'Nhập hàng',
      document: { code: 'PN000005', label: 'Phiếu nhập PN000005', screen: 'goods_receipt', date: '2026-12-03' },
      branch: { code: 'CN01' },
      dqg: { status: 'SENT', sent: 1, total: 1 },
    });
  });
});

describe('StockLedgerDocumentsService — kiểm tra đầu vào', () => {
  it('fromDate sau toDate → 400', async () => {
    const { service, repository } = build();
    await expect(
      service.list({ limit: 20, fromDate: '2026-12-05', toDate: '2026-12-01' } as never, ADMIN),
    ).rejects.toMatchObject({ errorCode: ErrorCode.HTTP_BAD_REQUEST });
    expect(repository.findGroupPage).not.toHaveBeenCalled();
  });

  it('branchId chữ hoa của chính chi nhánh mình không bị 1506', async () => {
    const { service } = build();
    await expect(service.list({ limit: 20, branchId: B1.toUpperCase() } as never, STAFF_B1)).resolves.toBeDefined();
  });
});

describe('StockLedgerDocumentsService.detail', () => {
  const query = { branchId: B0, refType: 'GOODS_RECEIPT', refId: DOC, group: 'IMPORT' } as never;

  it('nhân viên chi nhánh khác → 1506 và không đọc dữ liệu', async () => {
    const { service, repository } = build({ groups: [group(1)] });
    await expect(service.detail(query, STAFF_B1)).rejects.toMatchObject({
      response: { code: ErrorCode.BRANCH_ACCESS_DENIED },
    });
    expect(repository.findGroupPage).not.toHaveBeenCalled();
    expect(repository.findDocMovements).not.toHaveBeenCalled();
  });

  it('không có nhóm → 1600', async () => {
    const { service } = build();
    await expect(service.detail(query, ADMIN)).rejects.toMatchObject({ errorCode: ErrorCode.RECORD_NOT_FOUND });
  });
});
