import { ReceiptStatus, RecordStatus } from '@prisma/client';
import { AuthRole } from 'src/common/types/common.enum';
import { ErrorCode } from 'src/common/types/error-code';
import { addDaysToDateOnly, parseDateOnly, todayInVietnam } from 'src/common/utils/date-only.util';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { GoodsReceiptDraftBuilder } from './goods-receipt-draft.builder';
import { GoodsReceiptLocker } from './goods-receipt-locker';
import { GoodsReceiptService } from './goods-receipt.service';

const BRANCH_A = '11111111-1111-4111-8111-111111111111';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';

function actor(role: AuthRole, branchId: string | null = null): RequestActor {
  return {
    user: { userId: `${role}-id`, sid: 's', email: null, role, branchId, roleLevel: 60 },
    ip: '127.0.0.1',
    userAgent: null,
    requestId: null,
  };
}
const PM_A = actor(AuthRole.PHARMACY_MANAGER, BRANCH_A);
const ADMIN = actor(AuthRole.ADMIN);

const FAR = addDaysToDateOnly(todayInVietnam(), 400);
const line = (overrides: Record<string, unknown> = {}) => ({
  productId: 'p1',
  productUnitId: 'u-box',
  quantity: 2,
  importPrice: 10_000,
  batchNumber: 'L1',
  manufacturingDate: addDaysToDateOnly(todayInVietnam(), -30),
  expiryDate: FAR,
  ...overrides,
});

function makeService(overrides: Record<string, jest.Mock> = {}) {
  const repository: Record<string, jest.Mock> = {
    findBranch: jest.fn().mockResolvedValue({ id: BRANCH_A, status: RecordStatus.ACTIVE }),
    findSupplier: jest.fn().mockResolvedValue({ id: 's1', status: RecordStatus.ACTIVE }),
    isValidReceiver: jest.fn().mockResolvedValue(true),
    findUnitsWithProduct: jest.fn().mockResolvedValue([
      {
        id: 'u-box',
        productId: 'p1',
        conversionRate: 10,
        status: RecordStatus.ACTIVE,
        isDeleted: false,
        product: { id: 'p1', status: RecordStatus.ACTIVE, isDeleted: false, code: 'SP1' },
      },
    ]),
    createHeader: jest.fn().mockResolvedValue({ id: 'r1' }),
    createItems: jest.fn().mockResolvedValue({ count: 1 }),
    findDetail: jest.fn().mockResolvedValue({ id: 'r1' }),
    findStatus: jest.fn(),
    // Khoá hàng đọc cùng dữ liệu với findStatus: mỗi test chỉ cần mock một chỗ.
    findStatusForUpdate: jest.fn((...args: unknown[]): unknown => repository.findStatus(...args)),
    transition: jest.fn().mockResolvedValue(1),
    findItemsForConfirm: jest.fn(),
    updateItemConversions: jest.fn(),
    findImportMovements: jest.fn(),
    findBatchesMovedSince: jest.fn(),
    softDeleteItems: jest.fn(),
    ...overrides,
  };
  const intake = {
    intake: jest.fn().mockResolvedValue({ batchIdByRefItem: new Map(), movements: [], auditEntries: [] }),
    withdraw: jest.fn().mockResolvedValue([]),
  };
  const transactions = { run: jest.fn((work: (ctx: unknown) => unknown) => work({ tx: {}, afterCommit: jest.fn() })) };
  const ledger = { apply: jest.fn().mockResolvedValue([]), lockBatches: jest.fn().mockResolvedValue([]) };
  const codes = { next: jest.fn().mockResolvedValue('PN000001') };
  const audit = { record: jest.fn() };
  // Khoá NCC khi huỷ phiếu đã xác nhận; nợ chi nhánh 0 nên kiểm "không âm" luôn qua.
  const debts = { lockSupplier: jest.fn(), debtOf: jest.fn().mockResolvedValue({ scoped: 0n, chain: 0n }) };
  const supplierPayments = {
    createForReceipt: jest.fn().mockResolvedValue({ id: 'pay1', code: 'TTPN000001', amount: 0n, auditEntries: [] }),
    releaseForReceiptCancel: jest.fn().mockResolvedValue([]),
  };
  // Locker và draftBuilder dùng thật trên repository giả: giữ nguyên kiểm tra nghiệp vụ của luồng lập/xác nhận.
  const locker = new GoodsReceiptLocker(repository as never, debts as never);
  const draftBuilder = new GoodsReceiptDraftBuilder(repository as never);
  const service = new GoodsReceiptService(
    repository as never,
    locker,
    debts as never,
    draftBuilder,
    intake as never,
    transactions as never,
    ledger as never,
    codes as never,
    supplierPayments as never,
    audit as never,
    { getGrantedCodes: jest.fn().mockResolvedValue(new Set(['goods-receipt:create'])) } as never,
    { assertNotSent: () => Promise.resolve() } as never,
  );
  return { service, repository, ledger, audit, intake, supplierPayments, debts };
}

type RecordCall = [unknown, Record<string, unknown>, Record<string, unknown>[]];

describe('GoodsReceiptService — lập phiếu', () => {
  it('PM không gửi branchId → phiếu thuộc chi nhánh của PM; server tự tính quy đổi và tiền', async () => {
    const { service, repository } = makeService();

    await service.create({ supplierId: 's1', items: [line()] } as never, PM_A);

    const [, header] = repository.createHeader.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(header).toMatchObject({
      branchId: BRANCH_A,
      subtotalAmount: 20_000n,
      totalAmount: 20_000n,
      code: 'PN000001',
    });
    const [, items] = repository.createItems.mock.calls[0] as [unknown, Record<string, unknown>[]];
    expect(items[0]).toMatchObject({ conversionRate: 10, baseQuantity: 20, totalPrice: 20_000n, receiptId: 'r1' });
  });

  it('ghi GOODS_RECEIPT.CREATED: branchIds [chi nhánh phiếu], nhãn + từ khoá = mã phiếu, amount = totalAmount (bigint)', async () => {
    const { service, audit } = makeService();

    await service.create({ supplierId: 's1', items: [line()] } as never, PM_A);

    expect(audit.record).toHaveBeenCalledTimes(1);
    const [, auditActor, entries] = audit.record.mock.calls[0] as RecordCall;
    expect(auditActor).toMatchObject({ userId: PM_A.user.userId, type: 'USER', ip: '127.0.0.1' });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      event: 'GOODS_RECEIPT.CREATED',
      entityType: 'goods_receipts',
      entityId: 'r1',
      entityLabel: 'PN000001',
      branchIds: [BRANCH_A],
      searchTerms: ['PN000001'],
      amount: 20_000n,
      after: { code: 'PN000001', totalAmount: '20000' },
    });
    expect(entries[0]).not.toHaveProperty('actorId');
  });

  it('PM gửi chi nhánh khác → 1506, không ghi gì', async () => {
    const { service, repository } = makeService();
    await expect(
      service.create({ branchId: BRANCH_B, supplierId: 's1', items: [line()] } as never, PM_A),
    ).rejects.toMatchObject({
      response: { code: ErrorCode.BRANCH_ACCESS_DENIED },
    });
    expect(repository.createHeader).not.toHaveBeenCalled();
  });

  it('ADMIN bắt buộc chọn chi nhánh', async () => {
    const { service } = makeService();
    await expect(service.create({ supplierId: 's1', items: [line()] } as never, ADMIN)).rejects.toMatchObject({
      errorCode: ErrorCode.HTTP_BAD_REQUEST,
    });
  });

  it('đơn vị nhập không thuộc sản phẩm → 1602', async () => {
    const { service } = makeService();
    await expect(
      service.create({ supplierId: 's1', items: [line({ productId: 'p-khac' })] } as never, PM_A),
    ).rejects.toMatchObject({ errorCode: ErrorCode.INVALID_REFERENCE });
  });

  it('chi nhánh ngừng hoạt động → 1706; NCC ngừng → 1710', async () => {
    const inactiveBranch = makeService({
      findBranch: jest.fn().mockResolvedValue({ id: BRANCH_A, status: RecordStatus.INACTIVE }),
    });
    await expect(
      inactiveBranch.service.create({ supplierId: 's1', items: [line()] } as never, PM_A),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.BRANCH_INACTIVE,
    });

    const inactiveSupplier = makeService({
      findSupplier: jest.fn().mockResolvedValue({ id: 's1', status: RecordStatus.INACTIVE }),
    });
    await expect(
      inactiveSupplier.service.create({ supplierId: 's1', items: [line()] } as never, PM_A),
    ).rejects.toMatchObject({ errorCode: ErrorCode.SUPPLIER_INACTIVE });
  });

  it('thiếu ngày sản xuất → 1002 "Thiếu ngày sản xuất", không ghi phiếu', async () => {
    const { service, repository } = makeService();
    await expect(
      service.create({ supplierId: 's1', items: [line({ manufacturingDate: undefined })] } as never, PM_A),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.HTTP_BAD_REQUEST,
      message: expect.stringContaining('Thiếu ngày sản xuất') as string,
    });
    expect(repository.createItems).not.toHaveBeenCalled();
  });

  it('ngày sản xuất hợp lệ → tạo được và lưu đúng ngày', async () => {
    const { service, repository } = makeService();
    await service.create({ supplierId: 's1', items: [line()] } as never, PM_A);
    expect(repository.createItems).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({ manufacturingDate: parseDateOnly(addDaysToDateOnly(todayInVietnam(), -30)) }),
      ]),
    );
  });

  it('ngày sản xuất không trước hạn dùng → 1002', async () => {
    const { service } = makeService();
    await expect(
      service.create({ supplierId: 's1', items: [line({ manufacturingDate: FAR })] } as never, PM_A),
    ).rejects.toMatchObject({ errorCode: ErrorCode.HTTP_BAD_REQUEST });
  });
});

describe('GoodsReceiptService — xác nhận', () => {
  const head = {
    id: 'r1',
    code: 'PN000001',
    status: ReceiptStatus.DRAFT,
    branchId: BRANCH_A,
    supplierId: 's1',
    receivedAt: null,
    totalAmount: 0n,
    paidAmount: 0n,
    discountAmount: 0n,
    supplierExpenseAmount: 0n,
    otherExpenseAmount: 0n,
  };
  const confirmItem = {
    id: 'i1',
    productId: 'p1',
    quantity: 2,
    conversionRate: 10,
    importPrice: 10_000,
    unitDiscount: 0,
    totalPrice: 20_000n,
    batchNumber: 'L1',
    manufacturingDate: parseDateOnly(addDaysToDateOnly(todayInVietnam(), -30)),
    expiryDate: parseDateOnly(FAR),
    productUnit: {
      conversionRate: 12,
      status: RecordStatus.ACTIVE,
      isDeleted: false,
      product: { status: RecordStatus.ACTIVE, isDeleted: false, code: 'SP1' },
    },
  };

  it('người khác đã xác nhận trước (đổi trạng thái có điều kiện trả 0) → 1701, không đụng kho', async () => {
    const { service, ledger } = makeService({
      findStatus: jest.fn().mockResolvedValue(head),
      transition: jest.fn().mockResolvedValue(0),
    });
    await expect(service.confirm('r1', PM_A)).rejects.toMatchObject({ errorCode: ErrorCode.INVALID_DOCUMENT_STATE });
    expect(ledger.apply).not.toHaveBeenCalled();
  });

  it('N1: xác nhận khoá NCC TRƯỚC khi khoá phiếu / chiếm phiếu / nhập kho (lock order)', async () => {
    const { service, repository, intake, debts } = makeService({
      findStatus: jest.fn().mockResolvedValue(head),
      findItemsForConfirm: jest.fn().mockResolvedValue([confirmItem]),
    });
    await service.confirm('r1', PM_A);
    const order = (fn: jest.Mock) => fn.mock.invocationCallOrder[0];
    expect(debts.lockSupplier).toHaveBeenCalledWith({}, head.supplierId);
    expect(order(debts.lockSupplier)).toBeLessThan(order(repository.findStatusForUpdate));
    expect(order(debts.lockSupplier)).toBeLessThan(order(repository.transition));
    expect(order(debts.lockSupplier)).toBeLessThan(order(intake.intake));
  });

  it('N1: NCC của nháp đổi giữa lúc đọc và lúc khoá phiếu → 1701, không nhập kho', async () => {
    const { service, intake } = makeService({
      findStatus: jest
        .fn()
        .mockResolvedValueOnce(head)
        .mockResolvedValueOnce({ ...head, supplierId: 'other-supplier' }),
    });
    await expect(service.confirm('r1', PM_A)).rejects.toMatchObject({ errorCode: ErrorCode.INVALID_DOCUMENT_STATE });
    expect(intake.intake).not.toHaveBeenCalled();
  });

  it('K8: hệ số quy đổi lấy lúc xác nhận — ghi lại dòng, nhập đúng số viên mới, kèm cảnh báo', async () => {
    const { service, repository, intake } = makeService({
      findStatus: jest.fn().mockResolvedValue(head),
      findItemsForConfirm: jest.fn().mockResolvedValue([confirmItem]),
    });

    const result = await service.confirm('r1', PM_A);

    expect(repository.updateItemConversions).toHaveBeenCalledWith({}, [
      { id: 'i1', conversionRate: 12, baseQuantity: 24 },
    ]);
    const [, request] = intake.intake.mock.calls[0] as [unknown, { type: string; lines: Record<string, unknown>[] }];
    expect(request.type).toBe('IMPORT');
    expect(request.lines[0]).toMatchObject({ quantity: 24, unitCost: 833, supplierId: 's1', goodsReceiptItemId: 'i1' });
    expect(result.warnings[0]).toContain('hệ số quy đổi đã đổi');
  });

  it('ghi GOODS_RECEIPT.CONFIRMED (amount = totalAmount) gom chung entry của phiếu chi tự sinh và lô thừa hưởng thu hồi — 1 lần record', async () => {
    const paymentEntry = { event: 'SUPPLIER_PAYMENT.CREATED', entityId: 'pay1', branchIds: [BRANCH_A] };
    const recallEntry = { event: 'BATCH.RECALLED', entityId: 'b-new', branchIds: [BRANCH_A], reason: 'QĐ' };
    const { service, audit, intake, supplierPayments } = makeService({
      findStatus: jest.fn().mockResolvedValue({ ...head, totalAmount: 20_000n, paidAmount: 5_000n }),
      findItemsForConfirm: jest.fn().mockResolvedValue([confirmItem]),
    });
    supplierPayments.createForReceipt.mockResolvedValue({
      id: 'pay1',
      code: 'TTPN000001',
      amount: 5_000n,
      auditEntries: [paymentEntry],
    });
    intake.intake.mockResolvedValue({ batchIdByRefItem: new Map(), movements: [], auditEntries: [recallEntry] });

    await service.confirm('r1', PM_A);

    expect(supplierPayments.createForReceipt).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ id: 'r1', code: 'PN000001' }),
      5_000n,
      expect.anything(),
      { actorId: PM_A.user.userId },
    );
    expect(audit.record).toHaveBeenCalledTimes(1);
    const [, , entries] = audit.record.mock.calls[0] as RecordCall;
    expect(entries).toEqual([
      paymentEntry,
      recallEntry,
      expect.objectContaining({
        event: 'GOODS_RECEIPT.CONFIRMED',
        entityId: 'r1',
        entityLabel: 'PN000001',
        branchIds: [BRANCH_A],
        searchTerms: ['PN000001'],
        amount: 20_000n,
        before: { status: 'DRAFT' },
        after: { status: 'CONFIRMED', lines: 1 },
      }),
    ]);
  });

  it('lô hết hạn tính tới hôm xác nhận → 1702, không đưa hàng vào kho', async () => {
    const { service, intake } = makeService({
      findStatus: jest.fn().mockResolvedValue(head),
      findItemsForConfirm: jest
        .fn()
        .mockResolvedValue([{ ...confirmItem, expiryDate: parseDateOnly(todayInVietnam()) }]),
    });
    await expect(service.confirm('r1', PM_A)).rejects.toMatchObject({ errorCode: ErrorCode.BATCH_EXPIRED });
    expect(intake.intake).not.toHaveBeenCalled();
  });

  it('nháp cũ thiếu ngày sản xuất → 1002 khi hoàn thành, không đưa hàng vào kho', async () => {
    const { service, intake } = makeService({
      findStatus: jest.fn().mockResolvedValue(head),
      findItemsForConfirm: jest.fn().mockResolvedValue([{ ...confirmItem, manufacturingDate: null }]),
    });
    await expect(service.confirm('r1', PM_A)).rejects.toMatchObject({
      errorCode: ErrorCode.HTTP_BAD_REQUEST,
      message: expect.stringContaining('Thiếu ngày sản xuất') as string,
    });
    expect(intake.intake).not.toHaveBeenCalled();
  });

  it('phiếu ngoài phạm vi → 1600 (truy vấn đã kèm điều kiện chi nhánh)', async () => {
    const findStatus = jest.fn().mockResolvedValue(null);
    const { service } = makeService({ findStatus });
    await expect(service.confirm('r1', PM_A)).rejects.toMatchObject({ errorCode: ErrorCode.RECORD_NOT_FOUND });
    expect(findStatus).toHaveBeenCalledWith({}, 'r1', { branchId: BRANCH_A });
  });
});

describe('GoodsReceiptService — huỷ', () => {
  it('phiếu đã xác nhận mà lô đã xuất → 1707, không đảo bút toán', async () => {
    const { service, ledger, intake } = makeService({
      findStatus: jest.fn().mockResolvedValue({ id: 'r1', status: ReceiptStatus.CONFIRMED, branchId: BRANCH_A }),
      findImportMovements: jest
        .fn()
        .mockResolvedValue([{ batchId: 'b1', quantity: 20, unitCost: 1000, refItemId: 'i1', createdAt: new Date() }]),
      findBatchesMovedSince: jest.fn().mockResolvedValue([{ batchId: 'b1' }]),
    });
    ledger.lockBatches.mockResolvedValue([{ id: 'b1', batchNumber: 'L1' }]);

    await expect(service.cancel('r1', { reason: 'sai' }, PM_A)).rejects.toMatchObject({
      errorCode: ErrorCode.BATCH_ALREADY_MOVED,
    });
    expect(intake.withdraw).not.toHaveBeenCalled();
  });

  it('phiếu đã xác nhận, lô chưa xuất: rút hàng qua intake (trả giá vốn) với lô đã khoá', async () => {
    const lockedRows = [{ id: 'b1', batchNumber: 'L1', quantityOnHand: 20, importPrice: 1000 }];
    const { service, ledger, intake } = makeService({
      findStatus: jest.fn().mockResolvedValue({ id: 'r1', status: ReceiptStatus.CONFIRMED, branchId: BRANCH_A }),
      findImportMovements: jest
        .fn()
        .mockResolvedValue([{ batchId: 'b1', quantity: 20, unitCost: 1000, refItemId: 'i1', createdAt: new Date() }]),
      findBatchesMovedSince: jest.fn().mockResolvedValue([]),
    });
    ledger.lockBatches.mockResolvedValue(lockedRows);

    await service.cancel('r1', { reason: 'Gõ nhầm giá' }, PM_A);

    expect(intake.withdraw).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        refId: 'r1',
        locked: lockedRows,
        lines: [{ batchId: 'b1', quantity: 20, unitCost: 1000, refItemId: 'i1' }],
      }),
    );
    expect(ledger.apply).not.toHaveBeenCalled();
  });

  it('phiếu nháp: chỉ đổi trạng thái, ghi GOODS_RECEIPT.CANCELLED có lý do', async () => {
    const { service, ledger, audit } = makeService({
      findStatus: jest.fn().mockResolvedValue({
        id: 'r1',
        code: 'PN000001',
        status: ReceiptStatus.DRAFT,
        branchId: BRANCH_A,
        totalAmount: 20_000n,
      }),
    });
    await service.cancel('r1', { reason: 'Không nhập nữa' }, PM_A);
    expect(ledger.apply).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledTimes(1);
    const [, , entries] = audit.record.mock.calls[0] as RecordCall;
    expect(entries).toEqual([
      expect.objectContaining({
        event: 'GOODS_RECEIPT.CANCELLED',
        entityLabel: 'PN000001',
        branchIds: [BRANCH_A],
        amount: 20_000n,
        reason: 'Không nhập nữa',
        before: { status: 'DRAFT' },
        after: { status: 'CANCELLED' },
      }),
    ]);
  });

  it('phiếu đã xác nhận: entry huỷ phiếu chi tự sinh đi chung 1 lần record với GOODS_RECEIPT.CANCELLED', async () => {
    const released = [{ event: 'SUPPLIER_PAYMENT.CANCELLED', entityId: 'pay1', branchIds: [BRANCH_A] }];
    const { service, audit, supplierPayments } = makeService({
      findStatus: jest.fn().mockResolvedValue({
        id: 'r1',
        code: 'PN000001',
        status: ReceiptStatus.CONFIRMED,
        branchId: BRANCH_A,
        supplierId: 's1',
        totalAmount: 20_000n,
      }),
      findImportMovements: jest.fn().mockResolvedValue([]),
    });
    supplierPayments.releaseForReceiptCancel.mockResolvedValue(released);

    await service.cancel('r1', { reason: 'Sai NCC' }, PM_A);

    expect(supplierPayments.releaseForReceiptCancel).toHaveBeenCalledWith({}, expect.objectContaining({ id: 'r1' }), {
      actorId: PM_A.user.userId,
    });
    expect(audit.record).toHaveBeenCalledTimes(1);
    const [, , entries] = audit.record.mock.calls[0] as RecordCall;
    expect(entries).toEqual([
      released[0],
      expect.objectContaining({ event: 'GOODS_RECEIPT.CANCELLED', reason: 'Sai NCC', before: { status: 'CONFIRMED' } }),
    ]);
  });
});

describe('GoodsReceiptService — sửa nháp', () => {
  it('ghi GOODS_RECEIPT.UPDATED, amount = totalAmount mới, before/after tiền là chuỗi', async () => {
    const { service, audit } = makeService({
      findStatus: jest.fn().mockResolvedValue({
        id: 'r1',
        code: 'PN000001',
        status: ReceiptStatus.DRAFT,
        branchId: BRANCH_A,
        supplierId: 's1',
        receiverId: null,
        paymentMethod: null,
        discountAmount: 0n,
        supplierExpenseAmount: 0n,
        otherExpenseAmount: 0n,
        totalAmount: 10_000n,
        paidAmount: 0n,
      }),
      softDeleteItems: jest.fn().mockResolvedValue({ count: 1 }),
    });

    await service.update('r1', { supplierId: 's1', items: [line()] } as never, PM_A);

    expect(audit.record).toHaveBeenCalledTimes(1);
    const [, , entries] = audit.record.mock.calls[0] as RecordCall;
    expect(entries[0]).toMatchObject({
      event: 'GOODS_RECEIPT.UPDATED',
      entityLabel: 'PN000001',
      branchIds: [BRANCH_A],
      searchTerms: ['PN000001'],
      amount: 20_000n,
      before: { totalAmount: '10000', lines: 1 },
      after: { totalAmount: '20000', lines: 1 },
    });
  });
});
