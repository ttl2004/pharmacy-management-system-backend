import { Injectable } from '@nestjs/common';
import { AdjustmentType, DqgSubmissionStatus, Prisma, StockRefType } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import { todayInVietnam } from 'src/common/utils/date-only.util';
import { SCREEN_OF_ADJUSTMENT, type DqgDocScreen } from '../../../feature-dqg/dqg-transaction.service';
import type { LedgerCursor } from './ledger-cursor';
import type { LedgerDqgSubmissionRow } from './ledger-dqg';
import { movementTypeOf, StockLedgerType } from './ledger-type';

/**
 * Cửa sổ ban đầu (số bút toán mới nhất đọc để tìm các nhóm của trang), nới × `growth` mỗi vòng nếu chưa đủ nhóm; quá
 * `max` thì bỏ cận dưới (quét toàn bộ phần còn lại). Xuất ra để db-spec thu nhỏ, thử cả đường nới/bỏ cận.
 */
export const ledgerWindowTuning = { initial: 400, growth: 16, max: 10_000 };

/** Bộ lọc của danh sách sổ kho gom theo phiếu (đã qua phạm vi chi nhánh ở service). */
export interface LedgerPageFilter {
  branchId?: string;
  refType?: StockRefType;
  refId?: string;
  productId?: string;
  /** Loại hiển thị khớp; null = mọi loại. */
  types: readonly StockLedgerType[] | null;
  from?: Date;
  toExclusive?: Date;
  cursor?: LedgerCursor;
  take: number;
}

export interface LedgerGroupRow {
  branchId: string;
  refType: StockRefType;
  refId: string;
  type: StockLedgerType;
  /** Thời điểm nhóm: bút toán sớm nhất (kiểm kho khớp hoàn toàn: lúc xác nhận phiếu). */
  at: Date;
  itemCount: number;
  totalQuantity: number;
  /** Σ SL × giá vốn; null khi không bút toán nào có giá vốn. */
  totalValue: number | null;
  createdBy: string | null;
  key: string;
}

export interface LedgerDocRef {
  code: string;
  screen: DqgDocScreen | null;
  /** YYYY-MM-DD (giờ VN) theo đúng cột ngày bộ lọc của màn đích. */
  date: string | null;
  /** Chứng từ gốc đã huỷ (phiếu nhập/hoá đơn/chuyển kho/phiếu điều chỉnh); loại không có khái niệm huỷ → false. */
  cancelled: boolean;
  /** Thời điểm huỷ (ISO); null khi chưa huỷ hoặc loại chứng từ không có. */
  cancelledAt: string | null;
}

const NOT_CANCELLED = { cancelled: false, cancelledAt: null } as const;
/** Trạng thái huỷ của chứng từ: `status` = CANCELLED (cột `cancelledAt` có thể null ở dữ liệu cũ). */
const cancelStateOf = (row: { status: string; cancelledAt: Date | null }) => ({
  cancelled: row.status === 'CANCELLED',
  cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
});

/** Loại hiển thị của một bút toán theo SQL: ADJUST tách theo loại phiếu điều chỉnh (thiếu phiếu → kiểm kho). */
const LEDGER_TYPE_SQL = Prisma.sql`(CASE WHEN m."type" = 'ADJUST'
  THEN (CASE WHEN a."type" = 'OTHER' THEN 'INTERNAL_USE' ELSE 'STOCK_TAKE' END)
  ELSE m."type"::text END)`;

const ADJUSTMENT_JOIN_SQL = Prisma.sql`LEFT JOIN "stock_adjustments" a ON m."refType" = 'STOCK_ADJUSTMENT' AND a."id" = m."refId"`;

/** Điều kiện lọc có dùng bí danh `a` (loại hiển thị tách ADJUST) → truy vấn cửa sổ cần JOIN phiếu. */
const needsAdjustmentJoin = (f: LedgerPageFilter) => !!f.types?.some((t) => movementTypeOf(t) === 'ADJUST');

const LINE_PRODUCT_SELECT = {
  id: true,
  code: true,
  name: true,
  type: true,
  trackBatches: true,
  drug: { select: { code: true, source: true, packagings: { select: { nationalUnitCode: true } } } },
  units: {
    where: { isBaseUnit: true, isDeleted: false },
    select: { isBaseUnit: true, nationalUnitCode: true, unit: { select: { nationalUnitCode: true } } },
    orderBy: [{ conversionRate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    take: 1,
  },
} satisfies Prisma.ProductSelect;

const LINE_BATCH_SELECT = { id: true, batchNumber: true, expiryDate: true } satisfies Prisma.StockBatchSelect;

const DETAIL_MOVEMENT_SELECT = {
  id: true,
  createdAt: true,
  type: true,
  quantity: true,
  balanceAfter: true,
  unitCost: true,
  batchId: true,
  note: true,
  product: { select: LINE_PRODUCT_SELECT },
  batch: { select: LINE_BATCH_SELECT },
} satisfies Prisma.StockMovementSelect;
export type LedgerDetailMovement = Prisma.StockMovementGetPayload<{ select: typeof DETAIL_MOVEMENT_SELECT }>;

const TAKE_ITEM_SELECT = {
  id: true,
  batchId: true,
  quantity: true,
  unitCost: true,
  systemQuantity: true,
  actualQuantity: true,
  bookQuantityAtConfirm: true,
  product: { select: LINE_PRODUCT_SELECT },
  batch: { select: LINE_BATCH_SELECT },
} satisfies Prisma.StockAdjustmentItemSelect;
export type LedgerTakeItem = Prisma.StockAdjustmentItemGetPayload<{ select: typeof TAKE_ITEM_SELECT }>;

export interface LedgerDqgConnection {
  connectedAt: Date;
  disconnectedAt: Date | null;
}

/** Dòng của phiếu đã dựng để gửi (khoá builder dùng: drug_id, batch_no, expiry_date). */
export interface LedgerPayloadItem {
  drugId: string;
  batchNo: string;
  expiryDate: string;
}

export interface LedgerDocSubmission {
  slot: string;
  status: DqgSubmissionStatus;
  dirty: boolean;
  /** null = không có payload (SKIPPED hoặc chưa dựng). */
  items: LedgerPayloadItem[] | null;
}

function payloadItemsOf(payload: Prisma.JsonValue | null): LedgerPayloadItem[] | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const items = (payload as { items?: unknown }).items;
  if (!Array.isArray(items)) return null;
  return items.flatMap((item): LedgerPayloadItem[] => {
    const row = item as { drug_id?: unknown; batch_no?: unknown; expiry_date?: unknown };
    return typeof row?.drug_id === 'string' && typeof row.batch_no === 'string' && typeof row.expiry_date === 'string'
      ? [{ drugId: row.drug_id, batchNo: row.batch_no, expiryDate: row.expiry_date }]
      : [];
  });
}

export interface LedgerAdjustmentHead {
  id: string;
  type: AdjustmentType;
  status: string;
  branchId: string;
  confirmedAt: Date | null;
  items: LedgerTakeItem[];
}

interface RawGroupRow {
  branchId: string;
  refType: StockRefType;
  refId: string;
  gtype: StockLedgerType;
  at: Date;
  itemCount: number;
  totalQuantity: number;
  totalValue: number | null;
  createdBy: string | null;
  key: string;
}

/** Truy vấn đọc cho sổ kho gom theo phiếu. Toàn bộ SQL thô dùng tham số (`Prisma.sql`), không nối chuỗi người dùng. */
@Injectable()
export class StockLedgerDocumentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Một trang nhóm sổ kho, mới nhất trước (thời gian nhóm DESC, khoá nhóm DESC). Nhóm = (chi nhánh, loại chứng từ, mã
   * chứng từ, loại hiển thị); phiếu kiểm kho đã xác nhận mà không có bút toán nào (khớp hoàn toàn) được UNION vào
   * như nhóm ảo (tổng SL 0, giá trị null) tại thời điểm xác nhận. Khi lọc `productId`, nhóm ảo áp cho phiếu có dòng của
   * hàng đó mà KHÔNG có bút toán của hàng đó (dòng khớp của phiếu có lệch hàng khác), nên không bao giờ thành 2 dòng. Lấy đúng `take` dòng (service xin `limit + 1`).
   *
   * Không gom cả sổ kho mỗi lần "Xem thêm": thời gian nhóm là bút toán SỚM NHẤT của nhóm nên mọi nhóm có thời gian
   * > L đều có đủ bút toán nằm trong cửa sổ [L, con trỏ]. Mỗi vòng chọn L = thời điểm của bút toán thứ `window` mới nhất
   * (đi theo index `[branchId, createdAt, id]`), lấy các nhóm ứng viên trong cửa sổ rồi gom ĐỦ bút toán của từng ứng
   * viên theo chứng từ (index `[refType, refId]`); chỉ giữ nhóm có thời gian > L (đã đủ và xếp hạng đúng). Chưa đủ
   * `take` nhóm thì nới cửa sổ (×`growth`); quá `max` thì bỏ cận dưới (quét tới hết — kết quả vẫn đúng, chỉ chậm hơn).
   * Mặc định 400 → 6.400 → bỏ cận: bộ lọc hiếm (loại/hàng ít bút toán) không phải lặp nhiều vòng OFFSET lớn vô ích.
   */
  async findGroupPage(f: LedgerPageFilter): Promise<LedgerGroupRow[]> {
    const conds = this.movementConds(f);
    const upper = f.cursor?.at;
    for (let window = ledgerWindowTuning.initial; ; window *= ledgerWindowTuning.growth) {
      const lower =
        window <= ledgerWindowTuning.max
          ? await this.findWindowLowerBound(conds, upper, window, needsAdjustmentJoin(f))
          : null;
      const page = await this.queryGroups(f, conds, lower);
      if (lower === null || page.length >= f.take) return page;
    }
  }

  /** Điều kiện lọc theo bút toán (bí danh `m` = stock_movements, `a` = stock_adjustments), chưa gồm con trỏ. */
  private movementConds(f: LedgerPageFilter): Prisma.Sql[] {
    const mv: Prisma.Sql[] = [];
    if (f.branchId) mv.push(Prisma.sql`m."branchId" = ${f.branchId}::uuid`);
    if (f.refType) mv.push(Prisma.sql`m."refType" = ${f.refType}::"StockRefType"`);
    if (f.refId) mv.push(Prisma.sql`m."refId" = ${f.refId}::uuid`);
    if (f.productId) mv.push(Prisma.sql`m."productId" = ${f.productId}::uuid`);
    if (f.from) mv.push(Prisma.sql`m."createdAt" >= ${f.from}::timestamptz`);
    if (f.toExclusive) mv.push(Prisma.sql`m."createdAt" < ${f.toExclusive}::timestamptz`);
    if (f.types) {
      // `m."type" IN` thu hẹp theo loại gốc; điều kiện loại hiển thị lọc tiếp phần tách ADJUST.
      const base = [...new Set(f.types.map(movementTypeOf))];
      mv.push(Prisma.sql`m."type" IN (${Prisma.join(base.map((t) => Prisma.sql`${t}::"StockMovementType"`))})`);
      // Loại hiển thị chỉ cần khi có ADJUST (tách theo phiếu); loại khác `m."type"` đã đủ — bỏ để không kéo JOIN phiếu
      // vào truy vấn cửa sổ, planner dùng được index `[type, createdAt, id]` để đọc ngược theo thời gian.
      if (base.includes('ADJUST')) {
        mv.push(Prisma.sql`${LEDGER_TYPE_SQL} IN (${Prisma.join(f.types.map((t) => Prisma.sql`${t}`))})`);
      }
    }
    return mv;
  }

  /** Thời điểm của bút toán thứ `window` mới nhất (≤ `upper`); null = ít hơn `window` bút toán, tức đã phủ hết. */
  private async findWindowLowerBound(
    conds: Prisma.Sql[],
    upper: Date | undefined,
    window: number,
    joinAdjustment: boolean,
  ): Promise<Date | null> {
    const where = [...conds];
    if (upper) where.push(Prisma.sql`m."createdAt" <= ${upper}::timestamptz`);
    const rows = await this.prisma.$queryRaw<{ at: Date }[]>(Prisma.sql`
      SELECT m."createdAt" AS "at"
      FROM "stock_movements" m
      ${joinAdjustment ? ADJUSTMENT_JOIN_SQL : Prisma.empty}
      ${where.length ? Prisma.sql`WHERE ${Prisma.join(where, ' AND ')}` : Prisma.empty}
      ORDER BY m."createdAt" DESC, m."id" DESC
      OFFSET ${window - 1} LIMIT 1`);
    return rows[0]?.at ?? null;
  }

  private async queryGroups(f: LedgerPageFilter, conds: Prisma.Sql[], lower: Date | null): Promise<LedgerGroupRow[]> {
    const candidateWhere = [...conds];
    if (f.cursor) candidateWhere.push(Prisma.sql`m."createdAt" <= ${f.cursor.at}::timestamptz`);
    if (lower) candidateWhere.push(Prisma.sql`m."createdAt" >= ${lower}::timestamptz`);
    const where = (list: Prisma.Sql[]) =>
      list.length ? Prisma.sql`WHERE ${Prisma.join(list, ' AND ')}` : Prisma.empty;

    // Nhóm ảo chỉ khi lọc cho phép phiếu kiểm kho: loại chứng từ rỗng/STOCK_ADJUSTMENT, loại hiển thị rỗng/STOCK_TAKE.
    const virtualAllowed =
      (!f.refType || f.refType === 'STOCK_ADJUSTMENT') && (!f.types || f.types.includes('STOCK_TAKE'));
    // Không lọc hàng: phiếu không có bút toán nào. Lọc hàng: phiếu không có bút toán CỦA hàng đó (còn nhóm thật thì
    // chỉ sinh ra khi có bút toán của hàng đó → hai nhánh loại trừ nhau, không ra 2 dòng cho một phiếu).
    const movementOfDoc = f.productId ? Prisma.sql`sm."productId" = ${f.productId}::uuid AND` : Prisma.empty;
    const vt: Prisma.Sql[] = [
      Prisma.sql`a."type" = 'STOCK_TAKE'`,
      Prisma.sql`a."status" = 'CONFIRMED'`,
      Prisma.sql`a."confirmedAt" IS NOT NULL`,
      Prisma.sql`NOT EXISTS (SELECT 1 FROM "stock_movements" sm
        WHERE ${movementOfDoc} sm."refType" = 'STOCK_ADJUSTMENT' AND sm."refId" = a."id")`,
    ];
    if (f.branchId) vt.push(Prisma.sql`a."branchId" = ${f.branchId}::uuid`);
    if (f.refId) vt.push(Prisma.sql`a."id" = ${f.refId}::uuid`);
    if (f.from) vt.push(Prisma.sql`a."confirmedAt" >= ${f.from}::timestamptz`);
    if (f.toExclusive) vt.push(Prisma.sql`a."confirmedAt" < ${f.toExclusive}::timestamptz`);
    // Chặn cửa sổ ngay trong nhánh ảo (bộ lọc ngoài cùng vẫn áp lại cho chắc).
    if (lower) vt.push(Prisma.sql`a."confirmedAt" > ${lower}::timestamptz`);
    if (f.cursor) vt.push(Prisma.sql`a."confirmedAt" <= ${f.cursor.at}::timestamptz`);
    if (f.productId) {
      vt.push(Prisma.sql`EXISTS (SELECT 1 FROM "stock_adjustment_items" i
        WHERE i."adjustmentId" = a."id" AND i."isDeleted" = false AND i."productId" = ${f.productId}::uuid)`);
    }
    const virtualItems = f.productId
      ? Prisma.sql`COUNT(DISTINCT i."productId") FILTER (WHERE i."productId" = ${f.productId}::uuid)`
      : Prisma.sql`COUNT(DISTINCT i."productId")`;
    const virtual = virtualAllowed
      ? Prisma.sql`
        UNION ALL
        SELECT a."branchId", 'STOCK_ADJUSTMENT'::"StockRefType" AS "refType", a."id" AS "refId",
               'STOCK_TAKE'::text AS "gtype", a."confirmedAt" AS "at",
               (SELECT ${virtualItems} FROM "stock_adjustment_items" i
                WHERE i."adjustmentId" = a."id" AND i."isDeleted" = false)::int AS "itemCount",
               0::float8 AS "totalQuantity", NULL::float8 AS "totalValue",
               COALESCE(a."confirmedBy", a."createdBy") AS "createdBy"
        FROM "stock_adjustments" a
        WHERE ${Prisma.join(vt, ' AND ')}`
      : Prisma.empty;

    // Bộ lọc sau cùng áp cho cả nhóm thật lẫn nhóm ảo. So sánh khoá phụ bằng COLLATE "C" cả ở ORDER BY lẫn cursor →
    // thứ tự xác định, không phụ thuộc locale của DB.
    const outer: Prisma.Sql[] = [];
    if (lower) outer.push(Prisma.sql`k."at" > ${lower}::timestamptz`);
    if (f.cursor) {
      outer.push(Prisma.sql`(k."at" < ${f.cursor.at}::timestamptz
        OR (k."at" = ${f.cursor.at}::timestamptz AND k."key" COLLATE "C" < ${f.cursor.key}::text COLLATE "C"))`);
    }

    const rows = await this.prisma.$queryRaw<RawGroupRow[]>(Prisma.sql`
      SELECT k.* FROM (
        SELECT t.*, (t."branchId"::text || '|' || t."refType"::text || '|' || t."refId"::text || '|' || t."gtype") AS "key"
        FROM (
          SELECT c."branchId", c."refType", c."refId", c."gtype",
                 agg."at", agg."itemCount", agg."totalQuantity", agg."totalValue", agg."createdBy"
          FROM (
            SELECT DISTINCT m."branchId", m."refType", m."refId", ${LEDGER_TYPE_SQL} AS "gtype"
            FROM "stock_movements" m
            LEFT JOIN "stock_adjustments" a ON m."refType" = 'STOCK_ADJUSTMENT' AND a."id" = m."refId"
            ${where(candidateWhere)}
          ) c
          CROSS JOIN LATERAL (
            SELECT MIN(g."createdAt") AS "at",
                   COUNT(DISTINCT g."productId")::int AS "itemCount",
                   SUM(g."quantity")::float8 AS "totalQuantity",
                   CASE WHEN COUNT(*) FILTER (WHERE g."unitCost" IS NULL) > 0 THEN NULL
                        ELSE SUM(g."quantity"::bigint * g."unitCost")::float8 END AS "totalValue",
                   (ARRAY_AGG(g."createdBy" ORDER BY g."createdAt", g."id"))[1] AS "createdBy"
            FROM (
              SELECT m."id", m."createdAt", m."productId", m."quantity", m."unitCost", m."createdBy"
              FROM "stock_movements" m
              LEFT JOIN "stock_adjustments" a ON m."refType" = 'STOCK_ADJUSTMENT' AND a."id" = m."refId"
              WHERE m."branchId" = c."branchId" AND m."refType" = c."refType" AND m."refId" = c."refId"
                AND ${LEDGER_TYPE_SQL} = c."gtype"
                ${conds.length ? Prisma.sql`AND ${Prisma.join(conds, ' AND ')}` : Prisma.empty}
            ) g
          ) agg
          ${virtual}
        ) t
      ) k
      ${where(outer)}
      ORDER BY k."at" DESC, k."key" COLLATE "C" DESC
      LIMIT ${f.take}`);

    return rows.map((r) => ({
      branchId: r.branchId,
      refType: r.refType,
      refId: r.refId,
      type: r.gtype,
      at: r.at,
      itemCount: r.itemCount,
      totalQuantity: Number(r.totalQuantity),
      totalValue: r.totalValue === null ? null : Number(r.totalValue),
      createdBy: r.createdBy,
      key: r.key,
    }));
  }

  /** Số mặt hàng theo phiếu kiểm kho (đủ mọi dòng phiếu, kể cả dòng khớp không có bút toán). */
  async countTakeItems(adjustmentIds: readonly string[]): Promise<Map<string, number>> {
    if (!adjustmentIds.length) return new Map();
    const rows = await this.prisma.$queryRaw<{ id: string; n: number }[]>(Prisma.sql`
      SELECT i."adjustmentId" AS "id", COUNT(DISTINCT i."productId")::int AS "n"
      FROM "stock_adjustment_items" i
      WHERE i."adjustmentId" IN (${Prisma.join(adjustmentIds.map((id) => Prisma.sql`${id}::uuid`))})
        AND i."isDeleted" = false
      GROUP BY i."adjustmentId"`);
    return new Map(rows.map((r) => [r.id, r.n]));
  }

  /**
   * Mã chứng từ + màn đích + ngày lọc của các chứng từ trong trang: mỗi loại một truy vấn (không N+1). Khoá map
   * `refType:refId`. Cùng nguồn màn đích với liên thông CSDL Dược (`SCREEN_OF_ADJUSTMENT`).
   */
  async findDocRefs(refs: readonly { refType: StockRefType; refId: string }[]): Promise<Map<string, LedgerDocRef>> {
    const idsOf = (type: StockRefType) => [...new Set(refs.filter((r) => r.refType === type).map((r) => r.refId))];
    const query = <T>(ids: string[], run: (ids: string[]) => Promise<T[]>) =>
      ids.length ? run(ids) : Promise.resolve([] as T[]);
    const [receipts, orders, transfers, adjustments, products] = await Promise.all([
      query(idsOf('GOODS_RECEIPT'), (ids) =>
        this.prisma.goodsReceipt.findMany({
          where: { id: { in: ids } },
          select: { id: true, code: true, createdAt: true, receivedAt: true, status: true, cancelledAt: true },
        }),
      ),
      query(idsOf('ORDER'), (ids) =>
        this.prisma.order.findMany({
          where: { id: { in: ids } },
          select: { id: true, code: true, createdAt: true, status: true, cancelledAt: true },
        }),
      ),
      query(idsOf('STOCK_TRANSFER'), (ids) =>
        this.prisma.stockTransfer.findMany({
          where: { id: { in: ids } },
          select: { id: true, code: true, createdAt: true, status: true, cancelledAt: true },
        }),
      ),
      query(idsOf('STOCK_ADJUSTMENT'), (ids) =>
        this.prisma.stockAdjustment.findMany({
          where: { id: { in: ids } },
          select: { id: true, code: true, type: true, documentDate: true, status: true, cancelledAt: true },
        }),
      ),
      query(idsOf('OPENING_STOCK'), (ids) =>
        this.prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, code: true } }),
      ),
    ]);
    const map = new Map<string, LedgerDocRef>();
    for (const r of receipts) {
      map.set(`GOODS_RECEIPT:${r.id}`, {
        code: r.code,
        screen: 'goods_receipt',
        date: todayInVietnam(r.receivedAt ?? r.createdAt),
        ...cancelStateOf(r),
      });
    }
    for (const o of orders) {
      map.set(`ORDER:${o.id}`, {
        code: o.code,
        screen: 'sales_order',
        date: todayInVietnam(o.createdAt),
        ...cancelStateOf(o),
      });
    }
    for (const t of transfers) {
      map.set(`STOCK_TRANSFER:${t.id}`, {
        code: t.code,
        screen: 'stock_transfer',
        date: todayInVietnam(t.createdAt),
        ...cancelStateOf(t),
      });
    }
    for (const a of adjustments) {
      map.set(`STOCK_ADJUSTMENT:${a.id}`, {
        code: a.code,
        screen: SCREEN_OF_ADJUSTMENT[a.type],
        date: todayInVietnam(a.documentDate),
        ...cancelStateOf(a),
      });
    }
    for (const p of products)
      map.set(`OPENING_STOCK:${p.id}`, { code: p.code, screen: null, date: null, ...NOT_CANCELLED });
    return map;
  }

  async findBranches(ids: readonly string[]): Promise<Map<string, { id: string; code: string; name: string }>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();
    const rows = await this.prisma.branch.findMany({
      where: { id: { in: unique } },
      select: { id: true, code: true, name: true },
    });
    return new Map(rows.map((b) => [b.id, b]));
  }

  async findUserNames(ids: readonly string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, fullName: true },
    });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  /**
   * Mọi lượt gửi liên thông của các chứng từ trong trang (một truy vấn). OR theo từng (loại chứng từ, danh sách id) để
   * dùng trọn index `[branchId, refType, refId]`.
   */
  async findSubmissions(
    docs: readonly { branchId: string; refType: StockRefType; refId: string }[],
  ): Promise<LedgerDqgSubmissionRow[]> {
    if (!docs.length) return [];
    const branchIds = [...new Set(docs.map((d) => d.branchId))];
    const refTypes = [...new Set(docs.map((d) => d.refType))];
    return this.prisma.dqgSubmission.findMany({
      where: {
        branchId: { in: branchIds },
        OR: refTypes.map((refType) => ({
          refType,
          refId: { in: [...new Set(docs.filter((d) => d.refType === refType).map((d) => d.refId))] },
        })),
      },
      select: { branchId: true, refType: true, refId: true, slot: true, status: true, dirty: true },
    });
  }

  /** Lượt gửi của MỘT chứng từ kèm payload đã dựng (để chi tiết biết dòng nào đã nằm trong phiếu gửi). */
  async findDocSubmissions(branchId: string, refType: StockRefType, refId: string): Promise<LedgerDocSubmission[]> {
    const rows = await this.prisma.dqgSubmission.findMany({
      where: { branchId, refType, refId },
      select: { slot: true, status: true, dirty: true, payload: true },
    });
    return rows.map((r) => ({ slot: r.slot, status: r.status, dirty: r.dirty, items: payloadItemsOf(r.payload) }));
  }

  /** Kết nối CSDL Dược của các chi nhánh (kể cả đã ngắt); không có dòng = chưa từng kết nối. Một truy vấn cho cả trang. */
  async findConnections(branchIds: readonly string[]): Promise<Map<string, LedgerDqgConnection>> {
    const unique = [...new Set(branchIds)];
    if (!unique.length) return new Map();
    const rows = await this.prisma.branchDqgConnection.findMany({
      where: { branchId: { in: unique } },
      select: { branchId: true, connectedAt: true, disconnectedAt: true },
    });
    return new Map(rows.map((r) => [r.branchId, { connectedAt: r.connectedAt, disconnectedAt: r.disconnectedAt }]));
  }

  /** Chi nhánh gửi của phiếu chuyển (builder dựa vào đây để xếp bút toán nhận hàng vào slot OUT hay IN). */
  async findTransferFromBranch(id: string): Promise<string | null> {
    const row = await this.prisma.stockTransfer.findUnique({ where: { id }, select: { fromBranchId: true } });
    return row?.fromBranchId ?? null;
  }

  /**
   * MỌI bút toán của một chứng từ tại chi nhánh (mọi loại), theo thứ tự ghi sổ. Chi tiết cần cả bút toán ngoài nhóm đang
   * xem vì số lượng ròng gửi CSDL Dược tính theo slot của builder (vd chuyển kho huỷ: TRANSFER_OUT + TRANSFER_IN của chi
   * nhánh gửi cùng một phiếu xuất).
   */
  findDocMovements(f: { branchId: string; refType: StockRefType; refId: string }): Promise<LedgerDetailMovement[]> {
    return this.prisma.stockMovement.findMany({
      where: { branchId: f.branchId, refType: f.refType, refId: f.refId },
      select: DETAIL_MOVEMENT_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Phiếu điều chỉnh kèm mọi dòng (dòng khớp của kiểm kho, chiều của xuất dùng nội bộ). */
  async findAdjustmentWithItems(id: string, branchId: string): Promise<LedgerAdjustmentHead | null> {
    return this.prisma.stockAdjustment.findFirst({
      where: { id, branchId },
      select: {
        id: true,
        type: true,
        status: true,
        branchId: true,
        confirmedAt: true,
        items: {
          where: { isDeleted: false },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: TAKE_ITEM_SELECT,
        },
      },
    });
  }
}
