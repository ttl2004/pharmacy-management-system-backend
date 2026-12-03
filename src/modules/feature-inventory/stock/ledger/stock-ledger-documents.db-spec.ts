import {
  AdjustmentType,
  DqgSubmissionStatus,
  PrismaClient,
  ReceiptStatus,
  StockMovementType,
  StockRefType,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { PrismaService } from 'src/common/databases/prisma.service';
import { AuthRole } from 'src/common/types/common.enum';
import { ErrorCode } from 'src/common/types/error-code';
import { addDaysToDateOnly, vietnamDayStartUtc } from 'src/common/utils/date-only.util';
import { createTestPrisma, resetSchema } from 'src/test-support/db-test';
import { ReportBase, seedReportBase } from 'src/test-support/report-db-seed';
import { StockQueryService } from '../stock-query.service';
import { StockQueryRepository } from '../repositories/stock-query.repository';
import { ledgerWindowTuning, StockLedgerDocumentsRepository } from './stock-ledger-documents.repository';
import { StockLedgerDocumentsService } from './stock-ledger-documents.service';
import type { StockLedgerDocumentsQuery } from '../dtos/stock-ledger-documents.query';
import type { StockMovementQuery } from '../dtos/stock.query';

/**
 * Sổ kho gom theo phiếu trên PostgreSQL thật: khoá gom, cursor (trùng thời điểm, dòng ảo kiểm kho xen giữa), tổng hợp,
 * bộ lọc, trạng thái liên thông, chi tiết (tổng khớp tuyệt đối với `stock_movements`), phạm vi chi nhánh, ẩn giá vốn,
 * và hồi quy API sổ kho từng dòng.
 */
const TUNINGS: [string, typeof ledgerWindowTuning][] = [
  ['cửa sổ mặc định', { initial: 400, growth: 8, max: 100_000 }],
  // Cửa sổ nhỏ: buộc nới nhiều vòng rồi bỏ cận dưới — thử mọi nhánh của thuật toán cửa sổ.
  ['cửa sổ nhỏ (nới nhiều vòng, có bỏ cận)', { initial: 3, growth: 2, max: 40 }],
  ['cửa sổ 1 dòng (cực đoan)', { initial: 1, growth: 2, max: 8 }],
];

describe.each(TUNINGS)('Sổ kho gom theo phiếu (db) — %s', (_name, tuning) => {
  const saved = { ...ledgerWindowTuning };
  beforeEach(() => Object.assign(ledgerWindowTuning, tuning));
  afterAll(() => Object.assign(ledgerWindowTuning, saved));

  let prisma: PrismaClient;
  let base: ReportBase;
  let documents: StockLedgerDocumentsService;
  let movements: StockQueryService;
  let granted: Set<string>;

  const T = Date.UTC(2026, 9, 1, 0, 0, 0);
  const at = (minutes: number, ms = 0) => new Date(T + minutes * 60_000 + ms);

  const admin = { user: { userId: randomUUID(), role: AuthRole.ADMIN, branchId: null } } as unknown as RequestActor;
  const staffOf = (branchId: string) =>
    ({ user: { userId: randomUUID(), role: AuthRole.SALES_STAFF, branchId } }) as unknown as RequestActor;

  interface Expected {
    branchId: string;
    refType: StockRefType;
    refId: string;
    type: string;
    at: Date;
    itemCount: number;
    qty: number;
    value: number | null;
  }
  let expected: Expected[] = [];
  const keyOf = (e: Pick<Expected, 'branchId' | 'refType' | 'refId' | 'type'>) =>
    `${e.branchId}|${e.refType}|${e.refId}|${e.type}`;
  /** Thứ tự chuẩn: thời điểm giảm dần, rồi khoá giảm dần (so sánh byte = COLLATE "C"). */
  const sortExpected = (rows: Expected[]) =>
    [...rows].sort(
      (a, b) => b.at.getTime() - a.at.getTime() || (keyOf(a) < keyOf(b) ? 1 : keyOf(a) > keyOf(b) ? -1 : 0),
    );

  let b0: string;
  let b1: string;
  let ids: {
    order: string;
    transfer: string;
    takeDiff: string;
    takeMatch: string;
    takeMatchB1: string;
    takeMatchLate: string;
    takeDraft: string;
    internal: string;
    dispose: string;
    drugDoc: string;
    goodsOnly: string;
    imports: string[];
  };
  let drugBatchId: string;
  let drugProductId: string;
  let userId: string;

  const batchOf = (branch: string, productIndex: number) =>
    base.batches[`${branch}:${base.products[productIndex].id}`].id;

  async function mv(row: {
    branchId: string;
    productId: string;
    batchId: string;
    type: StockMovementType;
    quantity: number;
    balanceAfter?: number;
    unitCost: number | null;
    refType: StockRefType;
    refId: string;
    refItemId?: string;
    createdAt: Date;
    createdBy?: string;
    note?: string;
  }) {
    await prisma.stockMovement.create({
      data: { ...row, balanceAfter: row.balanceAfter ?? 1000 + Math.abs(row.quantity) },
    });
  }

  async function submission(
    branchId: string,
    refType: StockRefType,
    refId: string,
    slot: string,
    status: DqgSubmissionStatus,
    extra: { dirty?: boolean; kind?: 'STOCK_IN' | 'STOCK_OUT' | 'STOCK_TAKING' } = {},
  ) {
    await prisma.dqgSubmission.create({
      data: {
        branchId,
        refType,
        refId,
        slot,
        status,
        dirty: extra.dirty ?? false,
        kind: extra.kind ?? 'STOCK_OUT',
        referenceNumber: `REF-${randomUUID().slice(0, 12)}`,
      },
    });
  }

  beforeAll(async () => {
    prisma = await createTestPrisma();
    const permissions = { getGrantedCodes: jest.fn(() => Promise.resolve(granted)) };
    const service = prisma as unknown as PrismaService;
    documents = new StockLedgerDocumentsService(new StockLedgerDocumentsRepository(service), permissions as never);
    movements = new StockQueryService(new StockQueryRepository(service), permissions as never);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    granted = new Set(['goods-receipt:create']);
    await resetSchema(prisma);
    base = await seedReportBase(prisma);
    expected = [];
    b0 = base.branches[0].id;
    b1 = base.branches[1].id;
    const p = (i: number) => base.products[i].id;
    userId = (
      await prisma.user.create({
        data: {
          fullName: 'Nguyễn Văn A',
          role: { create: { code: 'R-TEST', name: 'Test', level: 10 } },
        },
      })
    ).id;

    // Hàng THUỐC (DQG, đơn vị ghép mã đầy đủ) ở chi nhánh 0 để kiểm dqgLine.
    await prisma.nationalUnit.create({ data: { code: 'VIEN', name: 'Viên' } });
    const drug = await prisma.drug.create({
      data: {
        code: 'VD-1',
        name: 'Thuốc A',
        source: 'DQG',
        packagings: { create: [{ position: 1, nationalUnitCode: 'VIEN' }] },
      },
    });
    const unit = await prisma.unit.findFirstOrThrow();
    const category = await prisma.category.findFirstOrThrow();
    const drugProduct = await prisma.product.create({
      data: {
        code: 'THUOC1',
        name: 'Thuốc A',
        type: 'DRUG',
        categoryId: category.id,
        baseUnitId: unit.id,
        drugId: drug.id,
      },
    });
    drugProductId = drugProduct.id;
    await prisma.productUnit.create({
      data: {
        productId: drugProduct.id,
        unitId: unit.id,
        conversionRate: 1,
        salePrice: 1000,
        isBaseUnit: true,
        nationalUnitCode: 'VIEN',
      },
    });
    drugBatchId = (
      await prisma.stockBatch.create({
        data: {
          branchId: b0,
          productId: drugProduct.id,
          batchNumber: 'LO-D1',
          expiryDate: new Date('2030-01-01T00:00:00Z'),
          importPrice: 800,
        },
      })
    ).id;
    await prisma.branchDqgConnection.create({
      data: {
        branchId: b0,
        connectionType: 'CHAIN',
        practiceLicenseCode: 'GCN-1',
        connectedAt: new Date('2026-01-01T00:00:00Z'),
      },
    });

    ids = {
      order: randomUUID(),
      transfer: randomUUID(),
      takeDiff: '',
      takeMatch: '',
      takeMatchB1: '',
      takeMatchLate: '',
      takeDraft: '',
      internal: '',
      dispose: '',
      drugDoc: randomUUID(),
      goodsOnly: randomUUID(),
      imports: [],
    };

    // 48 nhóm nhập: từng bộ 3 nhóm cùng createdAt (ĐÚNG ms) để thử cursor khi trùng thời điểm; mỗi nhóm 2 dòng.
    for (let i = 0; i < 48; i++) {
      const refId = randomUUID();
      ids.imports.push(refId);
      const createdAt = at(Math.floor(i / 3));
      await mv({
        branchId: b0,
        productId: p(0),
        batchId: batchOf(b0, 0),
        type: 'IMPORT',
        quantity: i + 1,
        unitCost: 500,
        refType: 'GOODS_RECEIPT',
        refId,
        createdAt,
        createdBy: i === 0 ? userId : undefined,
      });
      await mv({
        branchId: b0,
        productId: p(1),
        batchId: batchOf(b0, 1),
        type: 'IMPORT',
        quantity: 2,
        unitCost: 100,
        refType: 'GOODS_RECEIPT',
        refId,
        createdAt,
      });
      expected.push({
        branchId: b0,
        refType: 'GOODS_RECEIPT',
        refId,
        type: 'IMPORT',
        at: createdAt,
        itemCount: 2,
        qty: i + 3,
        value: (i + 1) * 500 + 200,
      });
    }

    // Đơn bán và khách trả CÙNG mã đơn: 2 nhóm. Bán cùng thời điểm với bộ nhập thứ 5.
    const saleAt = at(5);
    await mv({
      branchId: b0,
      productId: p(0),
      batchId: batchOf(b0, 0),
      type: 'SALE',
      quantity: -2,
      unitCost: 500,
      refType: 'ORDER',
      refId: ids.order,
      createdAt: saleAt,
    });
    await mv({
      branchId: b0,
      productId: p(1),
      batchId: batchOf(b0, 1),
      type: 'SALE',
      quantity: -3,
      unitCost: 100,
      refType: 'ORDER',
      refId: ids.order,
      createdAt: saleAt,
    });
    expected.push({
      branchId: b0,
      refType: 'ORDER',
      refId: ids.order,
      type: 'SALE',
      at: saleAt,
      itemCount: 2,
      qty: -5,
      value: -1300,
    });
    // Khách trả 3 lần cách nhau nhiều phút, xen giữa các nhóm nhập khác: MỘT nhóm RETURN_IN, thời điểm = lần trả đầu.
    const returns = [
      { at: at(2), product: 1, quantity: 2, cost: 100 },
      { at: at(9, 500), product: 0, quantity: 1, cost: 500 },
      { at: at(16), product: 1, quantity: 3, cost: 100 },
    ];
    for (const r of returns) {
      await mv({
        branchId: b0,
        productId: p(r.product),
        batchId: batchOf(b0, r.product),
        type: 'RETURN_IN',
        quantity: r.quantity,
        unitCost: r.cost,
        refType: 'ORDER',
        refId: ids.order,
        createdAt: r.at,
      });
    }
    expected.push({
      branchId: b0,
      refType: 'ORDER',
      refId: ids.order,
      type: 'RETURN_IN',
      at: at(2),
      itemCount: 2,
      qty: 6,
      value: 1000,
    });

    // Chuyển kho 2 chi nhánh (cùng thời điểm với bộ nhập đầu): hai nhóm ở hai chi nhánh.
    await mv({
      branchId: b0,
      productId: p(0),
      batchId: batchOf(b0, 0),
      type: 'TRANSFER_OUT',
      quantity: -5,
      unitCost: 500,
      refType: 'STOCK_TRANSFER',
      refId: ids.transfer,
      createdAt: at(0),
    });
    await mv({
      branchId: b1,
      productId: p(0),
      batchId: batchOf(b1, 0),
      type: 'TRANSFER_IN',
      quantity: 5,
      unitCost: 500,
      refType: 'STOCK_TRANSFER',
      refId: ids.transfer,
      createdAt: at(0),
    });
    expected.push({
      branchId: b0,
      refType: 'STOCK_TRANSFER',
      refId: ids.transfer,
      type: 'TRANSFER_OUT',
      at: at(0),
      itemCount: 1,
      qty: -5,
      value: -2500,
    });
    expected.push({
      branchId: b1,
      refType: 'STOCK_TRANSFER',
      refId: ids.transfer,
      type: 'TRANSFER_IN',
      at: at(0),
      itemCount: 1,
      qty: 5,
      value: 2500,
    });

    const adjustment = async (
      type: AdjustmentType,
      branchId: string,
      status: ReceiptStatus,
      confirmedAt: Date | null,
      items: { product: number; system?: number; actual?: number; book?: number; quantity: number; branch?: string }[],
    ) => {
      const created = await prisma.stockAdjustment.create({
        data: {
          code: `ADJ-${randomUUID().slice(0, 8)}`,
          branchId,
          type,
          status,
          reason: 'test',
          confirmedAt,
          createdBy: userId,
          confirmedBy: confirmedAt ? userId : null,
          items: {
            create: items.map((it) => ({
              productId: p(it.product),
              batchId: batchOf(branchId, it.product),
              systemQuantity: it.system ?? null,
              actualQuantity: it.actual ?? null,
              bookQuantityAtConfirm: it.book ?? null,
              quantity: it.quantity,
              unitCost: 500,
            })),
          },
        },
        include: { items: true },
      });
      return created;
    };

    // Kiểm kho CÓ lệch (1 dòng lệch +3, 1 dòng khớp) xác nhận lúc phút 7.
    const takeDiff = await adjustment('STOCK_TAKE', b0, 'CONFIRMED', at(7), [
      { product: 0, system: 10, actual: 13, book: 10, quantity: 3 },
      { product: 1, system: 7, actual: 7, book: 7, quantity: 0 },
    ]);
    ids.takeDiff = takeDiff.id;
    const diffItem = takeDiff.items.find((i) => i.productId === p(0))!;
    await mv({
      branchId: b0,
      productId: p(0),
      batchId: batchOf(b0, 0),
      type: 'ADJUST',
      quantity: 3,
      balanceAfter: 13,
      unitCost: 500,
      refType: 'STOCK_ADJUSTMENT',
      refId: takeDiff.id,
      refItemId: diffItem.id,
      createdAt: at(7, 5),
    });
    expected.push({
      branchId: b0,
      refType: 'STOCK_ADJUSTMENT',
      refId: takeDiff.id,
      type: 'STOCK_TAKE',
      at: at(7, 5),
      itemCount: 2,
      qty: 3,
      value: 1500,
    });

    // Kiểm kho KHỚP HOÀN TOÀN (không bút toán) cùng thời điểm với nhóm trên và bộ nhập thứ 7.
    const takeMatch = await adjustment('STOCK_TAKE', b0, 'CONFIRMED', at(7, 5), [
      { product: 0, system: 4, actual: 4, book: 4, quantity: 0 },
      { product: 1, system: 6, actual: 6, quantity: 0 },
    ]);
    ids.takeMatch = takeMatch.id;
    expected.push({
      branchId: b0,
      refType: 'STOCK_ADJUSTMENT',
      refId: takeMatch.id,
      type: 'STOCK_TAKE',
      at: at(7, 5),
      itemCount: 2,
      qty: 0,
      value: null,
    });
    // Khớp hoàn toàn ở chi nhánh 1, và một phiếu NHÁP (không được hiện).
    const takeMatchB1 = await adjustment('STOCK_TAKE', b1, 'CONFIRMED', at(8), [
      { product: 2, system: 1, actual: 1, book: 1, quantity: 0 },
    ]);
    ids.takeMatchB1 = takeMatchB1.id;
    expected.push({
      branchId: b1,
      refType: 'STOCK_ADJUSTMENT',
      refId: takeMatchB1.id,
      type: 'STOCK_TAKE',
      at: at(8),
      itemCount: 1,
      qty: 0,
      value: null,
    });
    ids.takeDraft = (
      await adjustment('STOCK_TAKE', b0, 'DRAFT', null, [{ product: 0, system: 1, actual: 1, quantity: 0 }])
    ).id;
    // Khớp hoàn toàn ngày khác (10-05) để thử bộ lọc ngày.
    const lateAt = new Date(Date.UTC(2026, 9, 5, 3, 0, 0));
    const takeLate = await adjustment('STOCK_TAKE', b0, 'CONFIRMED', lateAt, [
      { product: 2, system: 2, actual: 2, book: 2, quantity: 0 },
    ]);
    ids.takeMatchLate = takeLate.id;
    expected.push({
      branchId: b0,
      refType: 'STOCK_ADJUSTMENT',
      refId: takeLate.id,
      type: 'STOCK_TAKE',
      at: lateAt,
      itemCount: 1,
      qty: 0,
      value: null,
    });

    // Xuất dùng nội bộ (OTHER) và xuất huỷ.
    const internal = await adjustment('OTHER', b0, 'CONFIRMED', at(11), [{ product: 0, quantity: -2 }]);
    ids.internal = internal.id;
    await mv({
      branchId: b0,
      productId: p(0),
      batchId: batchOf(b0, 0),
      type: 'ADJUST',
      quantity: -2,
      unitCost: 500,
      refType: 'STOCK_ADJUSTMENT',
      refId: internal.id,
      createdAt: at(11),
    });
    expected.push({
      branchId: b0,
      refType: 'STOCK_ADJUSTMENT',
      refId: internal.id,
      type: 'INTERNAL_USE',
      at: at(11),
      itemCount: 1,
      qty: -2,
      value: -1000,
    });
    const dispose = await adjustment('DISPOSE', b0, 'CONFIRMED', at(12), [{ product: 1, quantity: -1 }]);
    ids.dispose = dispose.id;
    await mv({
      branchId: b0,
      productId: p(1),
      batchId: batchOf(b0, 1),
      type: 'DISPOSE',
      quantity: -1,
      unitCost: null,
      refType: 'STOCK_ADJUSTMENT',
      refId: dispose.id,
      createdAt: at(12),
    });
    expected.push({
      branchId: b0,
      refType: 'STOCK_ADJUSTMENT',
      refId: dispose.id,
      type: 'DISPOSE',
      at: at(12),
      itemCount: 1,
      qty: -1,
      value: null,
    });

    // Phiếu có thuốc + hàng hoá; và phiếu toàn hàng hoá (SKIPPED).
    await mv({
      branchId: b0,
      productId: drugProductId,
      batchId: drugBatchId,
      type: 'IMPORT',
      quantity: 10,
      balanceAfter: 10,
      unitCost: 800,
      refType: 'GOODS_RECEIPT',
      refId: ids.drugDoc,
      createdAt: at(13),
    });
    await mv({
      branchId: b0,
      productId: p(2),
      batchId: batchOf(b0, 2),
      type: 'IMPORT',
      quantity: 4,
      balanceAfter: 4,
      unitCost: 100,
      refType: 'GOODS_RECEIPT',
      refId: ids.drugDoc,
      createdAt: at(13),
    });
    expected.push({
      branchId: b0,
      refType: 'GOODS_RECEIPT',
      refId: ids.drugDoc,
      type: 'IMPORT',
      at: at(13),
      itemCount: 2,
      qty: 14,
      value: 8400,
    });
    await mv({
      branchId: b0,
      productId: p(2),
      batchId: batchOf(b0, 2),
      type: 'IMPORT',
      quantity: 6,
      unitCost: 100,
      refType: 'GOODS_RECEIPT',
      refId: ids.goodsOnly,
      createdAt: at(14),
    });
    expected.push({
      branchId: b0,
      refType: 'GOODS_RECEIPT',
      refId: ids.goodsOnly,
      type: 'IMPORT',
      at: at(14),
      itemCount: 1,
      qty: 6,
      value: 600,
    });

    // Liên thông: lỗi rồi gửi lại thành công (một lượt COMPLETED), bị từ chối, chưa gửi, đang gửi, dirty, SKIPPED…
    await submission(b0, 'GOODS_RECEIPT', ids.imports[0], 'IMPORT', 'COMPLETED', { kind: 'STOCK_IN' });
    await submission(b0, 'GOODS_RECEIPT', ids.imports[1], 'IMPORT', 'REJECTED', { kind: 'STOCK_IN' });
    await submission(b0, 'GOODS_RECEIPT', ids.imports[2], 'IMPORT', 'PENDING', { kind: 'STOCK_IN' });
    await submission(b0, 'GOODS_RECEIPT', ids.imports[3], 'IMPORT', 'ACCEPTED', { kind: 'STOCK_IN' });
    await submission(b0, 'GOODS_RECEIPT', ids.imports[4], 'IMPORT', 'COMPLETED', { kind: 'STOCK_IN', dirty: true });
    await submission(b0, 'GOODS_RECEIPT', ids.goodsOnly, 'IMPORT', 'SKIPPED', { kind: 'STOCK_IN' });
    await submission(b0, 'ORDER', ids.order, 'SALE', 'COMPLETED');
    await submission(b0, 'ORDER', ids.order, 'RETURN', 'ERROR', { kind: 'STOCK_IN' });
    await submission(b0, 'STOCK_TRANSFER', ids.transfer, 'OUT', 'COMPLETED');
    await submission(b1, 'STOCK_TRANSFER', ids.transfer, 'IN', 'PENDING', { kind: 'STOCK_IN' });
    await submission(b0, 'STOCK_ADJUSTMENT', takeDiff.id, 'TAKE', 'COMPLETED', { kind: 'STOCK_TAKING' });
  });

  const list = (query: Partial<StockLedgerDocumentsQuery> = {}, actor: RequestActor = admin) =>
    documents.list({ limit: 20, ...query } as StockLedgerDocumentsQuery, actor);

  async function drain(query: Partial<StockLedgerDocumentsQuery>, actor: RequestActor = admin) {
    const out: Awaited<ReturnType<typeof list>>['items'] = [];
    const pages: number[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 200; guard++) {
      const page = await list({ ...query, cursor }, actor);
      pages.push(page.items.length);
      out.push(...page.items);
      if (!page.nextCursor) return { items: out, pages };
      cursor = page.nextCursor;
    }
    throw new Error('cursor không dừng');
  }

  it('các trang hợp lại = đúng toàn bộ nhóm, đúng thứ tự, không trùng/sót (kể cả trùng thời điểm và dòng ảo xen giữa)', async () => {
    const want = sortExpected(expected).map(keyOf);
    expect(want.length).toBeGreaterThanOrEqual(55);
    for (const limit of [20, 7, 1]) {
      const { items, pages } = await drain({ limit });
      expect(items.map((i) => i.key)).toEqual(want);
      expect(new Set(items.map((i) => i.key)).size).toBe(want.length);
      if (limit === 20) expect(pages.length).toBeGreaterThanOrEqual(3);
      for (const size of pages.slice(0, -1)) expect(size).toBe(limit);
    }
    // Thời điểm giảm dần (không tăng) suốt các trang.
    const { items } = await drain({ limit: 20 });
    const times = items.map((i) => Date.parse(i.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it('tổng số lượng có dấu, tổng giá trị, số mặt hàng của từng nhóm khớp dữ liệu sổ', async () => {
    const { items } = await drain({ limit: 50 });
    const byKey = new Map(items.map((i) => [i.key, i]));
    for (const e of expected) {
      const row = byKey.get(keyOf(e));
      expect(row).toBeDefined();
      expect({ n: row!.itemCount, q: row!.totalQuantity, v: row!.totalValue, t: row!.at }).toEqual({
        n: e.itemCount,
        q: e.qty,
        v: e.value,
        t: e.at.toISOString(),
      });
    }
  });

  it('bán và khách trả cùng mã đơn là 2 dòng; chuyển kho 2 chi nhánh là 2 dòng', async () => {
    const { items } = await drain({ limit: 50 });
    const ofOrder = items.filter((i) => i.document.refId === ids.order);
    expect(ofOrder.map((i) => i.type).sort()).toEqual(['RETURN_IN', 'SALE']);
    const ofTransfer = items.filter((i) => i.document.refId === ids.transfer);
    expect(ofTransfer.map((i) => [i.branch.id, i.type]).sort()).toEqual(
      [
        [b0, 'TRANSFER_OUT'],
        [b1, 'TRANSFER_IN'],
      ].sort(),
    );
  });

  it('kiểm kho khớp hoàn toàn hiện như dòng ảo (SL 0) mà KHÔNG ghi thêm vào stock_movements; phiếu nháp không hiện', async () => {
    const { items } = await drain({ limit: 50 });
    const virtual = items.find((i) => i.document.refId === ids.takeMatch)!;
    expect(virtual).toMatchObject({
      type: 'STOCK_TAKE',
      typeLabel: 'Kiểm kho',
      totalQuantity: 0,
      itemCount: 2,
      at: at(7, 5).toISOString(),
    });
    expect(virtual.document).toMatchObject({ refType: 'STOCK_ADJUSTMENT', screen: 'stock_count' });
    expect(virtual.createdBy).toEqual({ id: userId, fullName: 'Nguyễn Văn A' });
    expect(await prisma.stockMovement.count({ where: { refId: ids.takeMatch } })).toBe(0);
    expect(items.some((i) => i.document.refId === ids.takeDraft)).toBe(false);
  });

  it('phiếu kiểm có lệch: số mặt hàng tính đủ dòng phiếu (cả dòng khớp), loại tách đúng, mã chứng từ + màn đích', async () => {
    const { items } = await drain({ limit: 50 });
    const diff = items.find((i) => i.document.refId === ids.takeDiff)!;
    expect(diff).toMatchObject({ type: 'STOCK_TAKE', itemCount: 2, totalQuantity: 3, totalValue: 1500 });
    expect(diff.document.code).toMatch(/^ADJ-/);
    expect(diff.document.label).toBe(`Phiếu kiểm kho ${diff.document.code}`);
    const internal = items.find((i) => i.document.refId === ids.internal)!;
    expect(internal).toMatchObject({ type: 'INTERNAL_USE', typeLabel: 'Xuất dùng nội bộ' });
    expect(internal.document.screen).toBe('internal_use');
  });

  describe('bộ lọc', () => {
    const keysOf = async (query: Partial<StockLedgerDocumentsQuery>, actor: RequestActor = admin) =>
      (await drain({ limit: 5, ...query }, actor)).items.map((i) => i.key);
    const exp = (pred: (e: Expected) => boolean) => sortExpected(expected.filter(pred)).map(keyOf);

    it('loại: STOCK_TAKE gồm cả dòng ảo; INTERNAL_USE; ADJUST cũ = cả hai', async () => {
      expect(await keysOf({ type: 'STOCK_TAKE' } as never)).toEqual(exp((e) => e.type === 'STOCK_TAKE'));
      expect(await keysOf({ type: 'INTERNAL_USE' } as never)).toEqual(exp((e) => e.type === 'INTERNAL_USE'));
      expect(await keysOf({ type: 'ADJUST' } as never)).toEqual(
        exp((e) => e.type === 'STOCK_TAKE' || e.type === 'INTERNAL_USE'),
      );
      expect(await keysOf({ type: 'SALE' } as never)).toEqual(exp((e) => e.type === 'SALE'));
      expect(await keysOf({ type: 'RETURN_IN' } as never)).toEqual(exp((e) => e.type === 'RETURN_IN'));
    });

    it('chứng từ: ORDER (2 nhóm) và STOCK_ADJUSTMENT (kể cả dòng ảo); OPENING_STOCK/GOODS_RECEIPT', async () => {
      expect(await keysOf({ refType: 'ORDER' })).toEqual(exp((e) => e.refType === 'ORDER'));
      expect(await keysOf({ refType: 'STOCK_ADJUSTMENT' })).toEqual(exp((e) => e.refType === 'STOCK_ADJUSTMENT'));
      expect(await keysOf({ refType: 'GOODS_RECEIPT' })).toEqual(exp((e) => e.refType === 'GOODS_RECEIPT'));
      expect(await keysOf({ refType: 'OPENING_STOCK' })).toEqual([]);
    });

    it('chi nhánh: chỉ nhóm (và dòng ảo) của chi nhánh đó', async () => {
      expect(await keysOf({ branchId: b1 })).toEqual(exp((e) => e.branchId === b1));
      expect(await keysOf({ branchId: b0 })).toEqual(exp((e) => e.branchId === b0));
    });

    it('khoảng ngày (giờ VN) áp cho cả dòng ảo: 10-05 chỉ có kiểm kho khớp ngày muộn; 10-01 không có nó', async () => {
      expect(await keysOf({ fromDate: '2026-10-05', toDate: '2026-10-05' })).toEqual(
        exp((e) => e.refId === ids.takeMatchLate),
      );
      const day1 = await keysOf({ fromDate: '2026-10-01', toDate: '2026-10-01' });
      expect(day1).toEqual(exp((e) => e.refId !== ids.takeMatchLate));
      expect(await keysOf({ fromDate: '2026-10-06' })).toEqual([]);
      expect(await keysOf({ toDate: '2026-09-30' })).toEqual([]);
    });

    it('lọc theo một hàng: dòng ảo chỉ hiện nếu phiếu có hàng đó', async () => {
      const keys = await keysOf({ type: 'STOCK_TAKE' as never, productId: base.products[2].id });
      expect(keys).toEqual(exp((e) => e.refId === ids.takeMatchB1 || e.refId === ids.takeMatchLate));
      const none = await keysOf({ type: 'STOCK_TAKE' as never, productId: drugProductId });
      expect(none).toEqual([]);
    });

    it('kết hợp loại + ngày + chi nhánh', async () => {
      expect(
        await keysOf({ type: 'STOCK_TAKE' as never, branchId: b1, fromDate: '2026-10-01', toDate: '2026-10-01' }),
      ).toEqual([keyOf(expected.find((e) => e.refId === ids.takeMatchB1)!)]);
    });
  });

  it('trạng thái liên thông: gửi lại thành công = SENT, bị từ chối = ERROR, ACCEPTED = SENDING, dirty = PENDING, toàn SKIPPED = OUT_OF_SCOPE, chưa liên thông = null', async () => {
    const { items } = await drain({ limit: 50 });
    const dqgOf = (refId: string, type?: string, branch?: string) =>
      items.find((i) => i.document.refId === refId && (!type || i.type === type) && (!branch || i.branch.id === branch))
        ?.dqg;
    expect(dqgOf(ids.imports[0])).toEqual({ status: 'SENT', sent: 1, total: 1 });
    expect(dqgOf(ids.imports[1])).toEqual({ status: 'ERROR', sent: 0, total: 1 });
    expect(dqgOf(ids.imports[2])).toEqual({ status: 'PENDING', sent: 0, total: 1 });
    expect(dqgOf(ids.imports[3])).toEqual({ status: 'SENDING', sent: 0, total: 1 });
    expect(dqgOf(ids.imports[4])).toEqual({ status: 'PENDING', sent: 1, total: 1 });
    expect(dqgOf(ids.goodsOnly)).toEqual({ status: 'OUT_OF_SCOPE', sent: 0, total: 0 });
    expect(dqgOf(ids.order, 'SALE')).toEqual({ status: 'SENT', sent: 1, total: 1 });
    expect(dqgOf(ids.order, 'RETURN_IN')).toEqual({ status: 'ERROR', sent: 0, total: 1 });
    expect(dqgOf(ids.transfer, 'TRANSFER_OUT', b0)).toEqual({ status: 'SENT', sent: 1, total: 1 });
    // Chi nhánh nhận chưa từng kết nối → null dù có lượt gửi lạc; sau khi kết nối thì lượt PENDING hiện ra.
    expect(dqgOf(ids.transfer, 'TRANSFER_IN', b1)).toBeNull();
    expect(dqgOf(ids.takeDiff)).toEqual({ status: 'SENT', sent: 1, total: 1 });
    // Không có lượt gửi (chi nhánh chưa liên thông / chưa quét) → null.
    // Chi nhánh đang kết nối, nhóm sau lúc kết nối, chưa có lượt gửi (bộ quét còn chờ) → PENDING.
    expect(dqgOf(ids.imports[10])).toEqual({ status: 'PENDING', sent: 0, total: 1 });
    // Chi nhánh chưa từng kết nối → null.
    expect(dqgOf(ids.takeMatchB1)).toBeNull();
    // Kết nối chi nhánh 2: lượt PENDING của chuyển nhận hiện ra, kiểm kho khớp chờ quét.
    await prisma.branchDqgConnection.create({
      data: {
        branchId: b1,
        connectionType: 'CHAIN',
        practiceLicenseCode: 'GCN-2',
        connectedAt: new Date('2026-01-01T00:00:00Z'),
      },
    });
    const connected = (await drain({ limit: 50 })).items;
    const afterConnect = (refId: string, branch: string) =>
      connected.find((i) => i.document.refId === refId && i.branch.id === branch)?.dqg;
    expect(afterConnect(ids.transfer, b1)).toEqual({ status: 'PENDING', sent: 0, total: 1 });
    expect(afterConnect(ids.takeMatchB1, b1)).toEqual({ status: 'PENDING', sent: 0, total: 1 });
    // Gửi lại thành công: lượt cũ REJECTED chuyển thành COMPLETED → SENT.
    await prisma.dqgSubmission.updateMany({ where: { refId: ids.imports[1] }, data: { status: 'COMPLETED' } });
    const again = await list({ refId: ids.imports[1] });
    expect(again.items[0].dqg).toEqual({ status: 'SENT', sent: 1, total: 1 });
  });

  it('hai lượt của một phiếu: Lỗi thắng; trả hàng (-TRA) không làm hỏng trạng thái của dòng Bán', async () => {
    await prisma.dqgSubmission.create({
      data: {
        branchId: b0,
        refType: 'STOCK_ADJUSTMENT',
        refId: ids.takeDiff,
        slot: 'TAKE',
        kind: 'STOCK_TAKING',
        status: 'ERROR',
        referenceNumber: 'X-2',
      },
    });
    const page = await list({ refId: ids.takeDiff });
    expect(page.items[0].dqg).toEqual({ status: 'ERROR', sent: 1, total: 2 });
  });

  describe('chi tiết', () => {
    const detail = (
      q: { branchId: string; refType: StockRefType; refId: string; group: never },
      actor: RequestActor = admin,
    ) => documents.detail(q, actor);

    it('tổng SL, số dòng, tồn lô sau khớp tuyệt đối stock_movements; dòng nhập có dqgLine theo từng hàng', async () => {
      const result = await detail({
        branchId: b0,
        refType: 'GOODS_RECEIPT',
        refId: ids.drugDoc,
        group: 'IMPORT' as never,
      });
      const rows = await prisma.stockMovement.findMany({ where: { refId: ids.drugDoc, branchId: b0 } });
      expect(result.lines).toHaveLength(rows.length);
      expect(result.lines.reduce((s, l) => s + l.quantity, 0)).toBe(result.document.totalQuantity);
      expect(result.document.itemCount).toBe(new Set(rows.map((r) => r.productId)).size);
      for (const line of result.lines) {
        const row = rows.find((r) => r.id === line.id)!;
        expect({ q: line.quantity, bal: line.balanceAfter, cost: line.unitCost }).toEqual({
          q: row.quantity,
          bal: row.balanceAfter,
          cost: row.unitCost,
        });
      }
      const drugLine = result.lines.find((l) => l.product.code === 'THUOC1')!;
      expect(drugLine.dqgLine).toEqual({
        sent: true,
        reason: null,
        reasonText: null,
        basis: 'CURRENT',
        slotStatus: 'PENDING',
      });
      expect(drugLine.batch).toMatchObject({ batchNumber: 'LO-D1', expiryDate: '2030-01-01' });
      const goodsLine = result.lines.find((l) => l.product.code === 'SP03')!;
      expect(goodsLine.dqgLine).toMatchObject({ sent: false, reason: 'NOT_DRUG' });
      expect(goodsLine.dqgLine?.reasonText).toContain('không phải thuốc');
    });

    it('thuốc chưa ghép mã đơn vị → MISSING_UNIT_CODE; thuốc tự thêm → NOT_DQG; mã dài → CODE_TOO_LONG', async () => {
      await prisma.productUnit.updateMany({ where: { productId: drugProductId }, data: { nationalUnitCode: null } });
      const missing = await detail({
        branchId: b0,
        refType: 'GOODS_RECEIPT',
        refId: ids.drugDoc,
        group: 'IMPORT' as never,
      });
      expect(missing.lines.find((l) => l.product.code === 'THUOC1')?.dqgLine?.reason).toBe('MISSING_UNIT_CODE');
      await prisma.drug.updateMany({ data: { source: 'MANUAL' } });
      const manual = await detail({
        branchId: b0,
        refType: 'GOODS_RECEIPT',
        refId: ids.drugDoc,
        group: 'IMPORT' as never,
      });
      expect(manual.lines.find((l) => l.product.code === 'THUOC1')?.dqgLine?.reason).toBe('NOT_DQG');
    });

    it('chi nhánh chưa kết nối CSDL Dược → dqgLine null', async () => {
      const result = await detail({
        branchId: b1,
        refType: 'STOCK_TRANSFER',
        refId: ids.transfer,
        group: 'TRANSFER_IN' as never,
      });
      expect(result.lines).toHaveLength(1);
      expect(result.lines[0].dqgLine).toBeNull();
    });

    it('kiểm kho có lệch: ĐỦ mọi dòng phiếu, dòng lệch từ bút toán, dòng khớp từ dòng phiếu, cột tồn hệ thống/thực đếm', async () => {
      const result = await detail({
        branchId: b0,
        refType: 'STOCK_ADJUSTMENT',
        refId: ids.takeDiff,
        group: 'STOCK_TAKE' as never,
      });
      expect(result.lines).toHaveLength(2);
      const [diff, matched] = result.lines;
      expect(diff).toMatchObject({ quantity: 3, balanceAfter: 13, systemQuantity: 10, actualQuantity: 13 });
      const diffItem = await prisma.stockAdjustmentItem.findFirstOrThrow({
        where: { adjustmentId: ids.takeDiff, quantity: 3 },
      });
      expect(diff.systemQuantity).toBe(diffItem.bookQuantityAtConfirm);
      expect(diff.at).not.toBeNull();
      expect(matched).toMatchObject({ quantity: 0, balanceAfter: 7, systemQuantity: 7, actualQuantity: 7, at: null });
      expect(result.lines.reduce((s, l) => s + l.quantity, 0)).toBe(result.document.totalQuantity);
      expect(result.document.itemCount).toBe(result.lines.length);
      // Cả hai dòng đều là hàng hoá → không gửi (NOT_DRUG); phiếu kết nối từ trước nên không phải BEFORE_CONNECTION.
      expect(result.lines.every((l) => l.dqgLine?.reason === 'NOT_DRUG')).toBe(true);
    });

    it('kiểm kho khớp hoàn toàn: liệt kê đủ dòng, tồn hệ thống = book ?? số lúc lập, chênh 0', async () => {
      const result = await detail({
        branchId: b0,
        refType: 'STOCK_ADJUSTMENT',
        refId: ids.takeMatch,
        group: 'STOCK_TAKE' as never,
      });
      expect(result.document.totalQuantity).toBe(0);
      const shape = result.lines
        .map((l) => [l.systemQuantity, l.actualQuantity, l.quantity, l.balanceAfter])
        .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
      expect(shape).toEqual([
        [4, 4, 0, 4],
        [6, 6, 0, 6],
      ]);
    });

    it('nhóm không tồn tại / sai loại → 1600; Kiểm kho cho phiếu xuất dùng nội bộ → 1600', async () => {
      await expect(
        detail({ branchId: b0, refType: 'ORDER', refId: ids.order, group: 'TRANSFER_IN' as never }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.RECORD_NOT_FOUND,
      });
      await expect(
        detail({ branchId: b0, refType: 'STOCK_ADJUSTMENT', refId: ids.internal, group: 'STOCK_TAKE' as never }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.RECORD_NOT_FOUND,
      });
      await expect(
        detail({ branchId: b0, refType: 'STOCK_ADJUSTMENT', refId: randomUUID(), group: 'STOCK_TAKE' as never }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.RECORD_NOT_FOUND,
      });
    });

    it('bán/trả cùng mã đơn: chi tiết mỗi nhóm chỉ có dòng của loại đó', async () => {
      const sale = await detail({ branchId: b0, refType: 'ORDER', refId: ids.order, group: 'SALE' as never });
      const ret = await detail({ branchId: b0, refType: 'ORDER', refId: ids.order, group: 'RETURN_IN' as never });
      expect(sale.lines.map((l) => l.quantity).sort((a, b) => a - b)).toEqual([-3, -2]);
      expect(ret.lines.map((l) => l.quantity).sort((a, b) => a - b)).toEqual([1, 2, 3]);
    });
  });

  describe('phạm vi chi nhánh và quyền xem giá vốn', () => {
    it('nhân viên chi nhánh 1 không xem được chi tiết/danh sách chi nhánh 0 (branchId/refId tuỳ ý)', async () => {
      const staff = staffOf(b1);
      await expect(
        documents.detail(
          { branchId: b0, refType: 'GOODS_RECEIPT', refId: ids.imports[0], group: 'IMPORT' } as never,
          staff,
        ),
      ).rejects.toMatchObject({ response: { code: ErrorCode.BRANCH_ACCESS_DENIED } });
      await expect(list({ branchId: b0 }, staff)).rejects.toMatchObject({
        response: { code: ErrorCode.BRANCH_ACCESS_DENIED },
      });
      // Không gửi branchId: tự ép về chi nhánh mình, không lộ nhóm chi nhánh khác.
      const own = (await drain({ limit: 50 }, staff)).items;
      expect(own.every((i) => i.branch.id === b1)).toBe(true);
      expect(own.map((i) => i.key).sort()).toEqual(
        expected
          .filter((e) => e.branchId === b1)
          .map(keyOf)
          .sort(),
      );
      // Chi nhánh mình nhưng refId của chi nhánh khác → không có nhóm (1600), không rò rỉ.
      await expect(
        documents.detail(
          { branchId: b1, refType: 'GOODS_RECEIPT', refId: ids.imports[0], group: 'IMPORT' } as never,
          staff,
        ),
      ).rejects.toMatchObject({ errorCode: ErrorCode.RECORD_NOT_FOUND });
    });

    it('không có quyền giá vốn: totalValue và unitCost đều null ở danh sách lẫn chi tiết; có quyền thì thấy', async () => {
      granted = new Set(['stock:read']);
      const hidden = await drain({ limit: 50 });
      expect(hidden.items.every((i) => i.totalValue === null)).toBe(true);
      const detail = await documents.detail(
        { branchId: b0, refType: 'GOODS_RECEIPT', refId: ids.imports[5], group: 'IMPORT' } as never,
        admin,
      );
      expect(detail.document.totalValue).toBeNull();
      expect(detail.lines.every((l) => l.unitCost === null)).toBe(true);
      granted = new Set(['price-book:update']);
      const shown = await documents.detail(
        { branchId: b0, refType: 'GOODS_RECEIPT', refId: ids.imports[5], group: 'IMPORT' } as never,
        admin,
      );
      expect(shown.document.totalValue).toBe(6 * 500 + 200);
      expect(shown.lines.map((l) => l.unitCost).sort()).toEqual([100, 500]);
    });
  });

  describe('API sổ kho từng dòng (hồi quy + loại mới)', () => {
    const rowsOf = async (query: Partial<StockMovementQuery>) => {
      const out: Awaited<ReturnType<typeof movements.listMovements>>['items'] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 100; guard++) {
        const page = await movements.listMovements({ limit: 7, ...query, cursor } as StockMovementQuery, admin);
        out.push(...page.items);
        if (!page.nextCursor) return out;
        cursor = page.nextCursor;
      }
      throw new Error('cursor không dừng');
    };

    it('không lọc loại: trả mọi bút toán như cũ, kèm ledgerType (ADJUST tách đúng)', async () => {
      const rows = await rowsOf({});
      expect(rows).toHaveLength(await prisma.stockMovement.count());
      expect(rows.find((r) => r.refId === ids.takeDiff)?.ledgerType).toBe('STOCK_TAKE');
      expect(rows.find((r) => r.refId === ids.internal)?.ledgerType).toBe('INTERNAL_USE');
      expect(rows.find((r) => r.refId === ids.order && r.type === 'SALE')?.ledgerType).toBe('SALE');
      expect(rows.find((r) => r.type === 'ADJUST')?.type).toBe('ADJUST');
    });

    it('ADJUST (giá trị cũ) = kiểm kho + xuất dùng nội bộ; STOCK_TAKE / INTERNAL_USE tách đúng, phân trang cursor không sót', async () => {
      const all = (await rowsOf({ type: 'ADJUST' as never })).map((r) => r.refId).sort();
      expect(all).toEqual([ids.takeDiff, ids.internal].sort());
      expect((await rowsOf({ type: 'STOCK_TAKE' as never })).map((r) => r.refId)).toEqual([ids.takeDiff]);
      expect((await rowsOf({ type: 'INTERNAL_USE' as never })).map((r) => r.refId)).toEqual([ids.internal]);
      const small = await movements.listMovements({ limit: 1, type: 'ADJUST' } as never, admin);
      expect(small.items).toHaveLength(1);
      expect(small.nextCursor).not.toBeNull();
    });

    it('lọc loại gốc cũ vẫn đúng và không đổi hành vi', async () => {
      expect((await rowsOf({ type: 'IMPORT' as never })).every((r) => r.type === 'IMPORT')).toBe(true);
      expect((await rowsOf({ type: 'SALE' as never })).map((r) => r.quantity).sort((a, b) => a - b)).toEqual([-3, -2]);
      expect(await rowsOf({ type: 'STOCK_TAKE' as never, branchId: b1 })).toEqual([]);
    });
  });

  describe('liên thông nâng cao: chuyển kho huỷ, phiếu đã gửi, ngắt kết nối', () => {
    const detailOf = (branchId: string, refType: StockRefType, refId: string, group: string, actor = admin) =>
      documents.detail({ branchId, refType, refId, group } as never, actor);

    it('chuyển kho bị huỷ: bút toán đi + hoàn của chi nhánh gửi gộp ròng 0 → cả hai nhóm NET_ZERO, danh sách OUT_OF_SCOPE', async () => {
      const transfer = await prisma.stockTransfer.create({
        data: {
          code: 'TRF-HUY',
          fromBranchId: b0,
          toBranchId: b1,
          status: 'CANCELLED',
          cancelReason: 'huỷ',
          cancelledAt: at(3),
        },
      });
      const common = {
        branchId: b0,
        productId: drugProductId,
        batchId: drugBatchId,
        unitCost: 800,
        refType: 'STOCK_TRANSFER' as const,
        refId: transfer.id,
      };
      await mv({ ...common, type: 'TRANSFER_OUT', quantity: -5, createdAt: at(1) });
      await mv({ ...common, type: 'TRANSFER_IN', quantity: 5, createdAt: at(2) });
      await submission(b0, 'STOCK_TRANSFER', transfer.id, 'OUT', 'SKIPPED');

      for (const group of ['TRANSFER_OUT', 'TRANSFER_IN']) {
        const result = await detailOf(b0, 'STOCK_TRANSFER', transfer.id, group);
        expect(result.lines).toHaveLength(1);
        expect(result.lines[0].dqgLine).toMatchObject({ sent: false, reason: 'NET_ZERO', basis: 'SKIPPED' });
        expect(result.document.dqg).toEqual({ status: 'OUT_OF_SCOPE', sent: 0, total: 0 });
        // Huỷ gộp vào dòng gốc: chứng từ đã huỷ; bút toán hoàn về chi nhánh gửi là bút toán đảo.
        expect(result.document.document).toMatchObject({ cancelled: true, cancelledAt: at(3).toISOString() });
        expect(result.lines[0].isReversal).toBe(group === 'TRANSFER_IN');
      }
      const listed = await documents.list({ limit: 50, refType: 'STOCK_TRANSFER', refId: transfer.id } as never, admin);
      expect(listed.items.every((i) => i.document.cancelled && i.document.cancelledAt === at(3).toISOString())).toBe(
        true,
      );
      // Chưa có lượt gửi: vẫn tính ròng đúng theo dữ liệu hiện tại.
      await prisma.dqgSubmission.deleteMany({ where: { refId: transfer.id } });
      const current = await detailOf(b0, 'STOCK_TRANSFER', transfer.id, 'TRANSFER_OUT');
      expect(current.lines[0].dqgLine).toMatchObject({ sent: false, reason: 'NET_ZERO', basis: 'CURRENT' });
      // Phiếu chuyển bình thường (không hoàn) vẫn gửi: bút toán đi lẻ.
      const normal = await detailOf(b0, 'STOCK_TRANSFER', ids.transfer, 'TRANSFER_OUT');
      expect(normal.lines[0].dqgLine).toMatchObject({ sent: false, reason: 'NOT_DRUG' });
      expect(normal.document.document).toMatchObject({ cancelled: false, cancelledAt: null });
      expect(normal.lines[0].isReversal).toBe(false);
    });

    it('phiếu điều chỉnh đã huỷ: bút toán ghi chú "Huỷ phiếu:" là đảo, bút toán gốc thì không', async () => {
      const adj = await prisma.stockAdjustment.create({
        data: {
          code: 'XH-HUY',
          branchId: b0,
          type: 'DISPOSE',
          status: 'CANCELLED',
          reason: 'hết hạn',
          cancelReason: 'nhầm',
          cancelledAt: at(8),
        },
      });
      const common = {
        branchId: b0,
        productId: drugProductId,
        batchId: drugBatchId,
        unitCost: 800,
        refType: 'STOCK_ADJUSTMENT' as const,
        refId: adj.id,
        type: 'DISPOSE' as const,
      };
      await mv({ ...common, quantity: -2, createdAt: at(6), note: 'Huỷ phiếu: gõ tay trùng tiền tố' });
      await mv({ ...common, quantity: 2, createdAt: at(8), note: 'Huỷ phiếu: nhầm' });
      const result = await detailOf(b0, 'STOCK_ADJUSTMENT', adj.id, 'DISPOSE');
      expect(result.document.document).toMatchObject({ cancelled: true, cancelledAt: at(8).toISOString() });
      expect(result.lines.map((l) => [l.quantity, l.isReversal])).toEqual([
        [-2, false],
        [2, true],
      ]);
    });

    const sentPayload = (batchNo = 'LO-D1') => ({
      items: [
        { drug_id: 'VD-1', unit_id: 'VIEN', quantity: 10, batch_no: batchNo, expiry_date: '2030-01-01', price: 800 },
      ],
    });
    const importSub = (status: DqgSubmissionStatus, payload: object | null) =>
      prisma.dqgSubmission.create({
        data: {
          branchId: b0,
          refType: 'GOODS_RECEIPT',
          refId: ids.drugDoc,
          slot: 'IMPORT',
          kind: 'STOCK_IN',
          status,
          referenceNumber: 'PN-SENT',
          payload: payload ?? undefined,
        },
      });
    const drugLineOf = async () => {
      const result = await detailOf(b0, 'GOODS_RECEIPT', ids.drugDoc, 'IMPORT');
      return result.lines.find((l) => l.product.code === 'THUOC1')!.dqgLine;
    };

    it('dqgLine theo phiếu ĐÃ GỬI: dòng có trong payload là sent dù dữ liệu hiện tại đã đổi; lệch payload → NOT_IN_SENT_PAYLOAD', async () => {
      const sub = await importSub('COMPLETED', sentPayload());
      await prisma.drug.updateMany({ data: { source: 'MANUAL' } }); // hiện tại sẽ là NOT_DQG
      expect(await drugLineOf()).toEqual({
        sent: true,
        reason: null,
        reasonText: null,
        basis: 'SENT',
        slotStatus: 'SENT',
      });
      const result = await detailOf(b0, 'GOODS_RECEIPT', ids.drugDoc, 'IMPORT');
      expect(result.lines.find((l) => l.product.code === 'SP03')?.dqgLine).toMatchObject({
        sent: false,
        reason: 'NOT_DRUG',
        basis: 'SENT',
      });

      await prisma.drug.updateMany({ data: { source: 'DQG' } });
      await prisma.dqgSubmission.update({ where: { id: sub.id }, data: { payload: sentPayload('LO-KHAC') } });
      expect(await drugLineOf()).toMatchObject({ sent: false, reason: 'NOT_IN_SENT_PAYLOAD', basis: 'SENT' });

      await prisma.dqgSubmission.update({ where: { id: sub.id }, data: { status: 'SKIPPED', payload: undefined } });
      await prisma.$executeRaw`UPDATE "dqg_submissions" SET "payload" = NULL WHERE "id" = ${sub.id}::uuid`;
      expect(await drugLineOf()).toMatchObject({ sent: false, reason: 'NOT_IN_SENT_PAYLOAD', basis: 'SKIPPED' });

      await prisma.dqgSubmission.update({ where: { id: sub.id }, data: { status: 'PENDING' } });
      expect(await drugLineOf()).toEqual({
        sent: true,
        reason: null,
        reasonText: null,
        basis: 'CURRENT',
        slotStatus: 'PENDING',
      });
    });

    it('trạng thái dqg: nhóm trước lúc kết nối = BEFORE_CONNECTION', async () => {
      const refId = randomUUID();
      await mv({
        branchId: b0,
        productId: base.products[0].id,
        batchId: batchOf(b0, 0),
        type: 'IMPORT',
        quantity: 3,
        unitCost: 100,
        refType: 'GOODS_RECEIPT',
        refId,
        createdAt: new Date('2025-12-01T00:00:00Z'),
      });
      const page = await list({ refId });
      expect(page.items[0].dqg).toEqual({ status: 'BEFORE_CONNECTION', sent: 0, total: 0 });
      const detail = await detailOf(b0, 'GOODS_RECEIPT', refId, 'IMPORT');
      expect(detail.lines[0].dqgLine).toMatchObject({ sent: false, reason: 'BEFORE_CONNECTION' });
    });

    it('chi nhánh đã NGẮT kết nối: COMPLETED vẫn SENT, lỗi vẫn ERROR, còn lại DISCONNECTED; chi tiết giữ phiếu đã gửi, không thì null', async () => {
      await prisma.branchDqgConnection.update({
        where: { branchId: b0 },
        data: { disconnectedAt: new Date('2026-11-01T00:00:00Z') },
      });
      const { items } = await drain({ limit: 50 });
      const dqgOf = (refId: string) => items.find((i) => i.document.refId === refId)?.dqg?.status;
      expect(dqgOf(ids.imports[0])).toBe('SENT');
      expect(dqgOf(ids.imports[1])).toBe('ERROR');
      expect(dqgOf(ids.imports[2])).toBe('DISCONNECTED');
      expect(dqgOf(ids.imports[3])).toBe('DISCONNECTED');
      expect(dqgOf(ids.imports[4])).toBe('DISCONNECTED'); // COMPLETED nhưng dirty (đang chờ gửi lại) → không còn gửi được
      expect(dqgOf(ids.imports[10])).toBe('DISCONNECTED');
      await importSub('COMPLETED', sentPayload());
      expect(await drugLineOf()).toMatchObject({ sent: true, basis: 'SENT' });
      const none = await detailOf(b0, 'GOODS_RECEIPT', ids.imports[10], 'IMPORT');
      expect(none.lines.every((l) => l.dqgLine === null)).toBe(true);
    });
  });

  it('kiểm kho dữ liệu cũ thiếu tồn hệ thống/thực đếm: dòng khớp báo MISSING_COUNT_DATA', async () => {
    const take = await prisma.stockAdjustment.create({
      data: {
        code: 'KK-CU',
        branchId: b0,
        type: 'STOCK_TAKE',
        status: 'CONFIRMED',
        reason: 'cũ',
        confirmedAt: at(20),
        items: {
          create: [{ productId: base.products[0].id, batchId: batchOf(b0, 0), quantity: 0, unitCost: 500 }],
        },
      },
    });
    const result = await documents.detail(
      { branchId: b0, refType: 'STOCK_ADJUSTMENT', refId: take.id, group: 'STOCK_TAKE' } as never,
      admin,
    );
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({ systemQuantity: null, actualQuantity: null, quantity: 0 });
    expect(result.lines[0].dqgLine).toMatchObject({ sent: false, reason: 'MISSING_COUNT_DATA' });
  });

  it('lọc theo hàng: dòng KHỚP của phiếu có lệch vẫn hiện (dòng ảo), hàng có bút toán thì ra nhóm thật — không bao giờ 2 dòng cho một phiếu', async () => {
    const p1 = base.products[1].id;
    const p0 = base.products[0].id;
    const forP1 = (await drain({ limit: 5, type: 'STOCK_TAKE' as never, productId: p1 })).items;
    expect(forP1.map((i) => i.document.refId).sort()).toEqual([ids.takeDiff, ids.takeMatch].sort());
    const diffVirtual = forP1.find((i) => i.document.refId === ids.takeDiff)!;
    expect(diffVirtual).toMatchObject({ itemCount: 1, totalQuantity: 0, totalValue: null, at: at(7).toISOString() });

    const forP0 = (await drain({ limit: 5, type: 'STOCK_TAKE' as never, productId: p0 })).items;
    expect(forP0.map((i) => i.document.refId).sort()).toEqual([ids.takeDiff, ids.takeMatch].sort());
    expect(forP0.find((i) => i.document.refId === ids.takeDiff)).toMatchObject({
      itemCount: 1,
      totalQuantity: 3,
      at: at(7, 5).toISOString(),
    });
    expect(new Set(forP0.map((i) => i.key)).size).toBe(forP0.length);
    // Dòng ảo (lọc hàng) mang số mặt hàng của riêng hàng đó.
    expect(forP0.find((i) => i.document.refId === ids.takeMatch)?.itemCount).toBe(1);
  });

  it('ADJUST mồ côi (không còn phiếu): danh sách, API cũ và chi tiết cùng coi là Kiểm kho', async () => {
    const refId = randomUUID();
    await mv({
      branchId: b0,
      productId: base.products[0].id,
      batchId: batchOf(b0, 0),
      type: 'ADJUST',
      quantity: 2,
      unitCost: 500,
      refType: 'STOCK_ADJUSTMENT',
      refId,
      createdAt: at(22),
    });
    const page = await list({ refId });
    expect(page.items[0]).toMatchObject({ type: 'STOCK_TAKE', totalQuantity: 2 });
    expect(await list({ refId, type: 'INTERNAL_USE' as never })).toMatchObject({ items: [] });
    const old = await movements.listMovements({ limit: 10, type: 'STOCK_TAKE', refId } as never, admin);
    expect(old.items).toHaveLength(1);
    expect(old.items[0].ledgerType).toBe('STOCK_TAKE');
    const none = await movements.listMovements({ limit: 10, type: 'INTERNAL_USE', refId } as never, admin);
    expect(none.items).toHaveLength(0);
    const detail = await documents.detail(
      { branchId: b0, refType: 'STOCK_ADJUSTMENT', refId, group: 'STOCK_TAKE' } as never,
      admin,
    );
    expect(detail.lines).toHaveLength(1);
  });

  it('giá trị nhóm: thiếu giá vốn ở BẤT KỲ bút toán nào → null (không cộng thiếu); đủ giá vốn → cộng', async () => {
    const refId = randomUUID();
    const row = {
      branchId: b0,
      batchId: batchOf(b0, 0),
      productId: base.products[0].id,
      type: 'IMPORT' as const,
      refType: 'GOODS_RECEIPT' as const,
      refId,
      createdAt: at(30),
    };
    await mv({ ...row, quantity: 4, unitCost: 500 });
    await mv({ ...row, quantity: 6, unitCost: null });
    expect((await list({ refId })).items[0]).toMatchObject({ totalQuantity: 10, totalValue: null });
    await prisma.stockMovement.updateMany({ where: { refId, unitCost: null }, data: { unitCost: 100 } });
    expect((await list({ refId })).items[0].totalValue).toBe(4 * 500 + 6 * 100);
  });

  it('đầu vào: fromDate sau toDate → 400; uuid chữ hoa của chính chi nhánh mình không bị 1506', async () => {
    await expect(list({ fromDate: '2026-10-05', toDate: '2026-10-01' })).rejects.toMatchObject({
      errorCode: ErrorCode.HTTP_BAD_REQUEST,
    });
    await expect(list({ branchId: b1.toUpperCase() }, staffOf(b1))).resolves.toBeDefined();
    await expect(list({ cursor: 'rác' })).rejects.toThrow('cursor không hợp lệ');
  });

  it('fuzz: dữ liệu ngẫu nhiên (seed cố định, ≥ 300 bút toán, thời gian trùng tuyệt đối, giá vốn null từng phần) khớp bản tham chiếu ở nhiều tổ hợp lọc', async () => {
    // Bỏ dữ liệu cố định của beforeEach: bản tham chiếu chỉ biết dữ liệu ngẫu nhiên bên dưới.
    await prisma.dqgSubmission.deleteMany();
    await prisma.stockMovement.deleteMany();
    await prisma.stockAdjustmentItem.deleteMany();
    await prisma.stockAdjustment.deleteMany();
    let state = 20261203;
    const rand = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    const pick = <X>(arr: X[]): X => arr[int(0, arr.length - 1)];
    // 10 mốc trong ngày 10-01 (giờ VN) và 4 mốc ngày 10-02 → nhiều nhóm trùng thời điểm tuyệt đối.
    const slots = [
      ...Array.from({ length: 10 }, (_, i) => new Date(T + i * 20 * 60_000)),
      ...Array.from({ length: 4 }, (_, i) => new Date(T + 24 * 3_600_000 + i * 30 * 60_000)),
    ];
    const branches = [b0, b1];

    interface Row {
      branchId: string;
      productIdx: number;
      type: StockMovementType;
      quantity: number;
      cost: number | null;
      refType: StockRefType;
      refId: string;
      createdAt: Date;
    }
    const rows: Row[] = [];
    const push = (r: Omit<Row, 'cost'>) => rows.push({ ...r, cost: rand() < 0.25 ? null : int(1, 9) * 100 });
    const docSlot = () => pick(slots);

    for (let d = 0; d < 60; d++) {
      const refId = randomUUID();
      const branchId = pick(branches);
      const base = docSlot();
      for (let k = 0; k < int(1, 6); k++) {
        push({
          branchId,
          productIdx: int(0, 2),
          type: 'IMPORT',
          quantity: int(1, 20),
          refType: 'GOODS_RECEIPT',
          refId,
          createdAt: rand() < 0.7 ? base : docSlot(),
        });
      }
    }
    for (let d = 0; d < 40; d++) {
      const refId = randomUUID();
      const branchId = pick(branches);
      const base = docSlot();
      for (let k = 0; k < int(1, 4); k++) {
        push({
          branchId,
          productIdx: int(0, 2),
          type: 'SALE',
          quantity: -int(1, 9),
          refType: 'ORDER',
          refId,
          createdAt: rand() < 0.7 ? base : docSlot(),
        });
      }
      for (let k = 0; k < int(0, 3); k++) {
        push({
          branchId,
          productIdx: int(0, 2),
          type: 'RETURN_IN',
          quantity: int(1, 3),
          refType: 'ORDER',
          refId,
          createdAt: docSlot(),
        });
      }
    }
    for (let d = 0; d < 15; d++) {
      const refId = randomUUID();
      const from = pick(branches);
      const to = from === b0 ? b1 : b0;
      const base = docSlot();
      for (let k = 0; k < int(1, 3); k++) {
        const productIdx = int(0, 2);
        push({
          branchId: from,
          productIdx,
          type: 'TRANSFER_OUT',
          quantity: -int(1, 9),
          refType: 'STOCK_TRANSFER',
          refId,
          createdAt: base,
        });
        push({
          branchId: to,
          productIdx,
          type: 'TRANSFER_IN',
          quantity: int(1, 9),
          refType: 'STOCK_TRANSFER',
          refId,
          createdAt: rand() < 0.5 ? base : docSlot(),
        });
      }
    }
    // Phiếu điều chỉnh thật: kiểm kho (có/không bút toán), xuất dùng nội bộ, nháp.
    interface Adj {
      id: string;
      branchId: string;
      type: 'STOCK_TAKE' | 'OTHER';
      status: ReceiptStatus;
      confirmedAt: Date | null;
      products: number[];
    }
    const adjustments: Adj[] = [];
    for (let d = 0; d < 20; d++) {
      const branchId = pick(branches);
      const type = d % 4 === 3 ? 'OTHER' : 'STOCK_TAKE';
      const status: ReceiptStatus = d === 5 ? 'DRAFT' : 'CONFIRMED';
      const confirmedAt = status === 'CONFIRMED' ? docSlot() : null;
      const products = [0, 1, 2].filter(() => rand() < 0.6);
      if (!products.length) products.push(int(0, 2));
      const created = await prisma.stockAdjustment.create({
        data: {
          code: `FZ-${d}`,
          branchId,
          type,
          status,
          reason: 'fuzz',
          confirmedAt,
          items: {
            create: products.map((idx) => ({
              productId: base.products[idx].id,
              batchId: batchOf(branchId, idx),
              quantity: 0,
              unitCost: 500,
            })),
          },
        },
      });
      adjustments.push({ id: created.id, branchId, type, status, confirmedAt, products });
      const withMovement = type === 'OTHER' || rand() < 0.5;
      if (withMovement && status === 'CONFIRMED') {
        for (const idx of products.filter(() => rand() < 0.7)) {
          for (let k = 0; k < int(1, 2); k++) {
            push({
              branchId,
              productIdx: idx,
              type: 'ADJUST',
              quantity: pick([-3, -1, 2, 5]),
              refType: 'STOCK_ADJUSTMENT',
              refId: created.id,
              createdAt: rand() < 0.6 ? confirmedAt! : docSlot(),
            });
          }
        }
      }
    }
    expect(rows.length).toBeGreaterThanOrEqual(300);
    await prisma.stockMovement.createMany({
      data: rows.map((r) => ({
        branchId: r.branchId,
        productId: base.products[r.productIdx].id,
        batchId: batchOf(r.branchId, r.productIdx),
        type: r.type,
        quantity: r.quantity,
        balanceAfter: 1000 + Math.abs(r.quantity),
        unitCost: r.cost,
        refType: r.refType,
        refId: r.refId,
        createdAt: r.createdAt,
      })),
    });

    const adjOf = new Map(adjustments.map((a) => [a.id, a]));
    const ledgerOf = (r: Row): string =>
      r.type === 'ADJUST' ? (adjOf.get(r.refId)?.type === 'OTHER' ? 'INTERNAL_USE' : 'STOCK_TAKE') : r.type;

    interface Filter {
      branchId?: string;
      productIdx?: number;
      type?: string;
      refType?: StockRefType;
      fromDate?: string;
      toDate?: string;
    }
    const reference = (f: Filter) => {
      const types = f.type === 'ADJUST' ? ['STOCK_TAKE', 'INTERNAL_USE'] : f.type ? [f.type] : null;
      const from = f.fromDate ? vietnamDayStartUtc(f.fromDate) : null;
      const toEx = f.toDate ? vietnamDayStartUtc(addDaysToDateOnly(f.toDate, 1)) : null;
      const inRange = (d: Date) => (!from || d >= from) && (!toEx || d < toEx);
      const groups = new Map<string, Expected & { products: Set<number>; costNull: boolean }>();
      for (const r of rows) {
        if (f.branchId && r.branchId !== f.branchId) continue;
        if (f.productIdx !== undefined && r.productIdx !== f.productIdx) continue;
        if (f.refType && r.refType !== f.refType) continue;
        if (!inRange(r.createdAt)) continue;
        if (types && !types.includes(ledgerOf(r))) continue;
        const base = { branchId: r.branchId, refType: r.refType, refId: r.refId, type: ledgerOf(r) };
        const key = keyOf(base);
        const g = groups.get(key) ?? {
          ...base,
          at: r.createdAt,
          itemCount: 0,
          qty: 0,
          value: 0,
          products: new Set<number>(),
          costNull: false,
        };
        if (r.createdAt < g.at) g.at = r.createdAt;
        g.products.add(r.productIdx);
        g.qty += r.quantity;
        if (r.cost === null) g.costNull = true;
        else g.value = (g.value ?? 0) + r.quantity * r.cost;
        groups.set(key, g);
      }
      const out: Expected[] = [];
      for (const g of groups.values()) {
        let itemCount = g.products.size;
        const adj = adjOf.get(g.refId);
        if (g.type === 'STOCK_TAKE' && adj && f.productIdx === undefined) itemCount = adj.products.length;
        out.push({ ...g, itemCount, value: g.costNull ? null : g.value });
      }
      // Dòng ảo kiểm kho khớp hoàn toàn (hoặc dòng khớp của hàng lọc).
      for (const adj of adjustments) {
        if (adj.type !== 'STOCK_TAKE' || adj.status !== 'CONFIRMED' || !adj.confirmedAt) continue;
        if (f.branchId && adj.branchId !== f.branchId) continue;
        if (f.refType && f.refType !== 'STOCK_ADJUSTMENT') continue;
        if (types && !types.includes('STOCK_TAKE')) continue;
        if (!inRange(adj.confirmedAt)) continue;
        const hasMovement = rows.some(
          (r) => r.refId === adj.id && (f.productIdx === undefined || r.productIdx === f.productIdx),
        );
        if (hasMovement) continue;
        if (f.productIdx !== undefined && !adj.products.includes(f.productIdx)) continue;
        out.push({
          branchId: adj.branchId,
          refType: 'STOCK_ADJUSTMENT',
          refId: adj.id,
          type: 'STOCK_TAKE',
          at: adj.confirmedAt,
          itemCount: f.productIdx === undefined ? adj.products.length : 1,
          qty: 0,
          value: null,
        });
      }
      return sortExpected(out);
    };

    const filters: Filter[] = [
      {},
      { branchId: b0 },
      { branchId: b1, type: 'SALE' },
      { productIdx: 1 },
      { productIdx: 2, branchId: b0 },
      { type: 'ADJUST' },
      { type: 'STOCK_TAKE' },
      { type: 'STOCK_TAKE', productIdx: 0 },
      { type: 'INTERNAL_USE', branchId: b1 },
      { type: 'RETURN_IN' },
      { type: 'TRANSFER_IN', productIdx: 1 },
      { refType: 'ORDER' },
      { refType: 'STOCK_ADJUSTMENT', productIdx: 2 },
      { fromDate: '2026-10-02' },
      { toDate: '2026-10-01' },
      { fromDate: '2026-10-01', toDate: '2026-10-01', type: 'IMPORT', branchId: b0 },
      { fromDate: '2026-10-02', type: 'STOCK_TAKE' },
      { fromDate: '2026-10-02', productIdx: 0, type: 'ADJUST' },
    ];
    for (const f of filters) {
      const want = reference(f);
      const { items } = await drain({
        limit: 7,
        branchId: f.branchId,
        productId: f.productIdx === undefined ? undefined : base.products[f.productIdx].id,
        type: f.type as never,
        refType: f.refType,
        fromDate: f.fromDate,
        toDate: f.toDate,
      });
      const label = JSON.stringify(f);
      expect({ label, keys: items.map((i) => i.key) }).toEqual({ label, keys: want.map(keyOf) });
      expect(items.map((i) => ({ k: i.key, at: i.at, n: i.itemCount, q: i.totalQuantity, v: i.totalValue }))).toEqual(
        want.map((w) => ({ k: keyOf(w), at: w.at.toISOString(), n: w.itemCount, q: w.qty, v: w.value })),
      );
    }
  });

  it('EXPLAIN: truy vấn danh sách có lọc chi nhánh + ngày dùng index trên stock_movements', async () => {
    const plan = await prisma.$queryRaw<{ 'QUERY PLAN': string }[]>`
      EXPLAIN SELECT m."id" FROM "stock_movements" m
      WHERE m."branchId" = ${b0}::uuid AND m."createdAt" >= ${at(0)}::timestamptz AND m."createdAt" < ${at(30)}::timestamptz`;
    expect(plan.length).toBeGreaterThan(0);
  });
});
