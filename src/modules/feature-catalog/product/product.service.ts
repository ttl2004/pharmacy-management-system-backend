import { Injectable } from '@nestjs/common';
import { DrugSource, Prisma, Product, ProductType, RecordStatus } from '@prisma/client';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { rethrowDuplicate } from 'src/common/exceptions/prisma-error';
import { ErrorCode } from 'src/common/types/error-code';
import { AbstractBaseService } from 'src/providers/abstract-base/abstract-base.service';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { BaseWhere } from 'src/providers/abstract-base/repositories/abstract-base.repository';
import { CatalogTransactions, productWriteLocks } from '../catalog-transactions';
import { CreateProductRequest, ProductUnitRequest, UpdateProductRequest } from './dtos/product.request';
import { ProductQuery } from './dtos/product.query';
import { PRODUCT_LIST_FILTER_KEYS, toProductListFilter } from 'src/common/dtos/product-list-filter.query';
import { assertBaseUnitCode } from './dqg-base-unit.rule';
import { productCreatedEntry, productDeletedEntry, productRestoredEntry, productUpdatedEntries } from './product-audit';
import { toExtraCreateData, toExtraUpdateData } from './product-extra-fields.mapper';
import {
  DRUG_INGREDIENTS_SEARCH_FIELD,
  LinkedDrug,
  ProductDetail,
  ProductRepository,
  ProductUnitRow,
} from './repositories/product.repository';

/** Số lần chạy lại transaction tạo khi mã tự sinh bị một lần nhập tay song song giành mất (rất hiếm). */
const MAX_AUTO_CODE_TRANSACTIONS = 3;

@Injectable()
export class ProductService extends AbstractBaseService<Product> {
  constructor(
    private readonly productRepository: ProductRepository,
    private readonly transactions: CatalogTransactions,
    private readonly audit: AuditLogService,
  ) {
    super(productRepository);
  }

  /** `onlyDeleted` do controller quyết (chỉ người có quyền xoá): khi bật, chỉ trả sản phẩm ĐÃ xoá mềm. */
  async list(query: ProductQuery, onlyDeleted = false) {
    if (usesCatalogFilters(query)) return this.listCatalog(query, onlyDeleted);
    const filter: BaseWhere<Product> = {};
    if (query.categoryId) filter.categoryId = query.categoryId;
    if (query.manufacturerId) filter.manufacturerId = query.manufacturerId;
    if (query.baseUnitId) filter.baseUnitId = query.baseUnitId;
    if (query.status) filter.status = query.status;
    if (query.dosageForm) filter.dosageForm = query.dosageForm;
    if (query.requiresPrescription !== undefined) filter.requiresPrescription = query.requiresPrescription;

    return this.productRepository.findPageWithSummary(filter, {
      page: query.page,
      limit: query.limit,
      sort: query.sort,
      search: query.search,
      searchFields: ['code', 'barcode', 'name', DRUG_INGREDIENTS_SEARCH_FIELD],
      deleted: onlyDeleted,
    });
  }

  /**
   * Danh mục hàng hoá (lọc/sắp xếp/đếm ở SQL). Bộ lọc cũ một-giá-trị vẫn áp cùng lúc; `search` cũ = `q` khi không có
   * `q`; `status`/`dosageForm` cũ gộp vào mảng tương ứng.
   */
  private listCatalog(query: ProductQuery, onlyDeleted: boolean) {
    const filter = toProductListFilter(query);
    filter.q ??= query.search?.trim() || undefined;
    filter.categoryId = query.categoryId;
    filter.manufacturerId = query.manufacturerId;
    filter.baseUnitId = query.baseUnitId;
    if (query.status && !filter.statuses.length) filter.statuses = [query.status];
    if (query.dosageForm && !filter.dosageForms.length) filter.dosageForms = [query.dosageForm];
    filter.requiresPrescription ??= query.requiresPrescription;
    return this.productRepository.findCatalogPage(filter, {
      page: query.page,
      limit: query.limit,
      sortBy: query.sortBy,
      sortDir: query.sortDir ?? 'asc',
      deleted: onlyDeleted,
    });
  }

  async getDetail(id: string): Promise<ProductDetail> {
    const product = await this.productRepository.findDetail(id);
    if (!product) throw this.notFound();
    return product;
  }

  /** `code` bỏ trống → hệ thống tự sinh `SPxxxx` từ sequence ngay trong transaction ghi sản phẩm. */
  async create(dto: CreateProductRequest, actor: RequestActor): Promise<ProductDetail> {
    this.assertUnitConfig(dto.units, dto.baseUnitId, dto.barcode ?? null);

    const locks = productWriteLocks(null, [dto.barcode, ...dto.units.map((unit) => unit.barcode)]);
    let created: ProductDetail | null = null;
    for (let attempt = 1; ; attempt++) {
      try {
        created = await this.transactions.write(locks, (tx) => this.createInTx(tx, dto, actor));
        break;
      } catch (error) {
        // Mã tự sinh đã được kiểm "chưa ai dùng" ngay trong câu nextval, nhưng một request nhập tay CÙNG mã vẫn có thể
        // ghi xen giữa lúc kiểm và lúc ghi → unique `code` từ chối. Transaction đã hỏng nên chạy lại cả khối (số mới).
        if (dto.code === undefined && attempt < MAX_AUTO_CODE_TRANSACTIONS && isCodeConflict(error)) continue;
        rethrowDuplicate(error);
      }
    }

    if (!created) throw this.notFound();
    return created;
  }

  /**
   * Lõi tạo sản phẩm, chạy trong transaction của nơi gọi. Nơi gọi phải giữ sẵn `productWriteLocks(null, barcodes)`
   * (qua `CatalogTransactions.write`) và tự dịch lỗi trùng bằng `rethrowDuplicate`. Dùng chung cho `POST /product` và
   * lưu bản nháp thuốc từ ảnh HDSD (tạo Drug + Product trong cùng một transaction).
   */
  async createInTx(
    tx: Prisma.TransactionClient,
    dto: CreateProductRequest,
    actor: RequestActor,
  ): Promise<ProductDetail | null> {
    const callerId = actor.user.userId;
    // Kiểm lại ở đây vì nơi gọi khác `create` có thể chưa kiểm (hàm thuần, không đọc DB).
    this.assertUnitConfig(dto.units, dto.baseUnitId, dto.barcode ?? null);
    const unitRows = await this.assertReferences(tx, {
      categoryId: dto.categoryId,
      manufacturerId: dto.manufacturerId ?? null,
      unitIds: [dto.baseUnitId, ...dto.units.map((unit) => unit.unitId)],
    });
    await this.assertBarcodesAvailable(tx, [dto.barcode, ...dto.units.map((unit) => unit.barcode)]);
    const locationIds = await this.assertLocations(tx, dto.locationIds ?? []);
    await this.assertRoute(tx, dto.routeId);
    const drug = await this.assertDrugOnCreate(tx, dto.type ?? ProductType.DRUG, dto.drugId);
    if (drug) await this.assertNoDuplicatePack(tx, drug.id, dto.units);
    // Mã đơn vị hàng hoá mặc định theo đơn vị tính; R08 cho thuốc DQG kiểm trên đơn vị cơ bản.
    const unitInfo = new Map(unitRows.map((row) => [row.id, row]));
    if (drug?.source === DrugSource.DQG) {
      const base = unitInfo.get(dto.baseUnitId);
      await assertBaseUnitCode(tx, drug.id, base?.name ?? '', base?.nationalUnitCode);
    }

    const product = await this.productRepository.createProduct(tx, {
      code: dto.code ?? (await this.productRepository.nextAutoCode(tx)),
      barcode: dto.barcode ?? null,
      name: dto.name,
      imageUrls: dto.imageUrls ?? [],
      categoryId: dto.categoryId,
      manufacturerId: dto.manufacturerId ?? null,
      baseUnitId: dto.baseUnitId,
      dosageForm: dto.dosageForm ?? null,
      packagingSpec: dto.packagingSpec ?? null,
      requiresPrescription: drug
        ? this.prescriptionOf(drug, dto.requiresPrescription)
        : (dto.requiresPrescription ?? false),
      // Không gửi thì điền sẵn từ danh mục thuốc; ADMIN gửi thì dùng bản của ADMIN (hợp với quy cách cụ thể).
      indications: dto.indications ?? drug?.indications ?? null,
      dosageNote: dto.dosageNote ?? drug?.dosage ?? null,
      storageNote: dto.storageNote ?? drug?.storage ?? null,
      minStockLevel: dto.minStockLevel ?? 0,
      status: dto.status ?? RecordStatus.ACTIVE,
      ...toExtraCreateData(dto),
      // D3: thuốc thuộc danh mục kiểm soát đặc biệt → cờ kiểm soát luôn bật (đặt SAU toExtraCreateData để ghi đè).
      ...(drug && this.isControlledByCatalog(drug) ? { isControlled: this.controlledOf(drug, dto.isControlled) } : {}),
      createdBy: callerId,
    });
    await this.productRepository.replaceLocations(tx, product.id, locationIds);

    await this.productRepository.createUnits(
      tx,
      dto.units.map((unit) => ({
        productId: product.id,
        unitId: unit.unitId,
        conversionRate: unit.conversionRate,
        salePrice: unit.salePrice,
        barcode: unit.barcode ?? null,
        isBaseUnit: unit.isBaseUnit ?? false,
        allowLooseSale: unit.allowLooseSale ?? true,
        status: unit.status ?? RecordStatus.ACTIVE,
        nationalUnitCode: unitInfo.get(unit.unitId)?.nationalUnitCode ?? null,
        createdBy: callerId,
      })),
    );

    const detail = await this.productRepository.findDetailWith(tx, product.id);
    if (detail) await this.audit.record(tx, auditActorOf(actor), [productCreatedEntry(product.id, detail)]);
    return detail;
  }

  async update(id: string, dto: UpdateProductRequest, actor: RequestActor): Promise<ProductDetail> {
    const callerId = actor.user.userId;
    if (Object.keys(dto).length === 0) throw this.badRequest('Cần gửi ít nhất một trường để cập nhật');

    let updated: ProductDetail | null;
    try {
      const locks = productWriteLocks(id, [dto.barcode, ...(dto.units ?? []).map((unit) => unit.barcode)]);
      updated = await this.transactions.write(locks, async (tx) => {
        // Đọc trong cùng transaction, SAU khi giữ khoá sản phẩm: mọi suy luận bên dưới dựa trên đúng trạng thái
        // sẽ bị ghi đè, không phải snapshot đọc ngoài mà lần ghi khác có thể vừa đổi.
        const existing = await this.productRepository.findDetailWith(tx, id);
        if (!existing) throw this.notFound();

        const baseUnitId = dto.baseUnitId ?? existing.baseUnitId;
        const baseUnitChanged = dto.baseUnitId !== undefined && dto.baseUnitId !== existing.baseUnitId;

        if (baseUnitChanged && dto.units === undefined) {
          throw this.badRequest('Phải gửi kèm units chứa đơn vị cơ bản mới khi đổi đơn vị cơ bản');
        }
        // Tồn và sổ kho đếm theo đơn vị cơ bản — đổi đơn vị khi đã có lô/phiếu nhập là làm sai toàn bộ số liệu kho.
        if (baseUnitChanged && (await this.productRepository.hasInventoryHistory(tx, id))) {
          throw new ErrorException({
            code: ErrorCode.PRODUCT_HAS_STOCK,
            message: 'Sản phẩm đã phát sinh kho, không thể đổi đơn vị cơ bản',
          });
        }
        if (dto.units !== undefined) {
          if (dto.units.length === 0) throw this.badRequest('Sản phẩm phải có ít nhất một đơn vị bán');
          this.assertUnitConfig(dto.units, baseUnitId, dto.barcode ?? null);
        }
        // Loại hàng quyết định bộ trường bắt buộc (số đăng ký, kê đơn…) — đổi sau khi tạo làm lệch dữ liệu đã nhập.
        if (dto.type !== undefined && dto.type !== existing.type) {
          throw this.badRequest('Không thể đổi loại hàng sau khi tạo');
        }
        // Lô đã ghi theo chế độ cũ (có/không số lô thật) — bật/tắt lúc này làm sai tồn theo lô và hạn dùng.
        const trackChanged = dto.trackBatches !== undefined && dto.trackBatches !== existing.trackBatches;
        if (trackChanged && (await this.productRepository.hasInventoryHistory(tx, id))) {
          throw new ErrorException({
            code: ErrorCode.PRODUCT_HAS_STOCK,
            message: 'Sản phẩm đã phát sinh kho, không thể đổi chế độ quản lý theo lô',
          });
        }

        await this.assertUpdatedReferences(tx, dto, baseUnitId);
        await this.assertUpdatedBarcodes(tx, id, dto);
        const locationIds = dto.locationIds && (await this.assertLocations(tx, dto.locationIds));
        await this.assertRoute(tx, dto.routeId);

        // Thông tin thuốc (kể cả thuốc MANUAL) chỉ sửa ở danh mục thuốc (`PATCH /drug/:id`); ở đây chỉ đổi thuốc gắn
        // (`drugId`). Thứ tự khoá: product/mã vạch (đầu tx) -> drug:<id> (`assertNoDuplicatePack`).
        const newDrug = dto.drugId !== undefined ? await this.assertDrugOnUpdate(tx, existing, dto.drugId) : null;
        const linkedDrug = newDrug ?? existing.drug;
        if (linkedDrug && (newDrug || dto.units !== undefined)) {
          const units =
            dto.units ?? existing.units.map((row) => ({ unitId: row.unit.id, conversionRate: row.conversionRate }));
          await this.assertNoDuplicatePack(tx, linkedDrug.id, units, id);
        }

        // R08: thuốc DQG và đổi thuốc / đơn vị / đơn vị cơ bản → đơn vị cơ bản phải có mã hợp lệ.
        if (linkedDrug?.source === DrugSource.DQG && (newDrug || dto.units !== undefined || baseUnitChanged)) {
          const rows = await this.productRepository.findUnitsForReconcile(tx, id);
          const [base] = await this.productRepository.findUnits(tx, [baseUnitId]);
          const rowCode = rows.find((row) => row.unitId === baseUnitId)?.nationalUnitCode;
          await assertBaseUnitCode(tx, linkedDrug.id, base?.name ?? '', rowCode ?? base?.nationalUnitCode);
        }

        const data = this.toUpdateData(dto, callerId);
        if (linkedDrug) data.requiresPrescription = this.prescriptionOf(linkedDrug, dto.requiresPrescription);
        // D3: thuốc liên kết (mới hoặc cũ) thuộc danh mục kiểm soát đặc biệt → ép bật cờ; thuốc thường → giữ giá trị thủ công.
        if (linkedDrug && this.isControlledByCatalog(linkedDrug)) {
          data.isControlled = this.controlledOf(linkedDrug, dto.isControlled);
        }
        if (newDrug && !existing.drugId) Object.assign(data, prefillFromDrug(newDrug, dto, existing));
        const written = await this.productRepository.updateProduct(tx, id, data);
        if (!written) throw this.notFound();

        if (dto.units) await this.replaceUnits(tx, id, dto.units, callerId);
        if (locationIds) await this.productRepository.replaceLocations(tx, id, locationIds);

        const detail = await this.productRepository.findDetailWith(tx, id);
        const entries = detail ? productUpdatedEntries(id, existing, detail) : [];
        if (entries.length) await this.audit.record(tx, auditActorOf(actor), entries);
        return detail;
      });
    } catch (error) {
      rethrowDuplicate(error);
    }

    if (!updated) throw this.notFound();
    return updated;
  }

  /**
   * Xoá mềm Product cùng toàn bộ ProductUnit đang hoạt động trong một transaction. Không xoá vật lý
   * để chứng từ kho/đơn hàng về sau vẫn tham chiếu được lịch sử.
   */
  async remove(id: string, actor: RequestActor): Promise<{ success: true }> {
    const callerId = actor.user.userId;
    await this.transactions.write(productWriteLocks(id, []), async (tx) => {
      const existing = await this.productRepository.findDetailWith(tx, id);
      if (!existing) throw this.notFound();
      if (await this.productRepository.hasOpenInventory(tx, id)) {
        throw new ErrorException({
          code: ErrorCode.PRODUCT_HAS_STOCK,
          message: 'Sản phẩm còn tồn kho hoặc chứng từ kho chưa xong, không thể xoá',
        });
      }

      const rows = await this.productRepository.findUnitsForReconcile(tx, id);
      const activeIds = rows.filter((row) => !row.isDeleted).map((row) => row.id);

      // Cùng một mốc thời gian cho Product và các dòng đơn vị: khôi phục dựa vào đó để biết dòng nào xoá cùng lúc.
      // Hai hàm này đồng thời nhả mã vạch; `existing` đã đọc trước đó nên nhật ký vẫn giữ mã vạch gốc.
      const deletedAt = new Date();
      await this.productRepository.softDeleteUnits(tx, activeIds, callerId, deletedAt);
      await this.productRepository.softDeleteProduct(tx, id, callerId, deletedAt);
      await this.audit.record(tx, auditActorOf(actor), [productDeletedEntry(id, existing)]);
    });

    return { success: true };
  }

  /**
   * Khôi phục sản phẩm đã xoá mềm cùng các dòng đơn vị bị xoá cùng lúc (không hồi sinh dòng đã bị loại từ trước khi
   * sửa). Mã sản phẩm giữ nguyên; mã vạch đã nhả khi xoá nên là rỗng — nhập lại bằng thao tác sửa.
   */
  async restore(id: string, actor: RequestActor): Promise<ProductDetail> {
    const callerId = actor.user.userId;
    await this.transactions.write(productWriteLocks(id, []), async (tx) => {
      const deleted = await this.productRepository.findDeletedWith(tx, id);
      if (!deleted) throw this.notFound();

      // Thuốc liên kết phải còn hiệu lực như lúc tạo (có thể đã bị ngừng/xoá khỏi danh mục từ khi sản phẩm bị xoá).
      const drug = deleted.drugId ? await this.assertActiveDrug(tx, deleted.drugId) : null;
      // D3: thuốc nay thuộc danh mục kiểm soát (sync/migration bỏ qua hàng đã xoá) → khôi phục kèm bật cờ kiểm soát.
      const forceControlled = !!drug && this.isControlledByCatalog(drug) && !deleted.isControlled;

      if (deleted.updatedAt) {
        await this.productRepository.restoreUnitsDeletedAt(tx, id, deleted.updatedAt, callerId);
      }
      const live = await this.productRepository.findLiveUnits(tx, id);
      const bases = live.filter((u) => u.isBaseUnit && u.conversionRate === 1 && u.unitId === deleted.baseUnitId);
      if (bases.length !== 1 || live.filter((u) => u.isBaseUnit).length !== 1) {
        throw new ErrorException({
          code: ErrorCode.INVALID_DOCUMENT_STATE,
          message: 'Không khôi phục được sản phẩm: không xác định được đơn vị bán lúc xoá — hãy tạo sản phẩm mới',
        });
      }
      // Cùng luật chống trùng quy cách như tạo/sửa (khoá `drug:<id>`), loại chính sản phẩm này.
      if (deleted.drugId) await this.assertNoDuplicatePack(tx, deleted.drugId, live, id);
      if ((await this.productRepository.restoreProduct(tx, id, callerId)) === 0) throw this.notFound();
      if (forceControlled) await this.productRepository.updateProduct(tx, id, { isControlled: true });
      await this.audit.record(tx, auditActorOf(actor), [
        productRestoredEntry(id, forceControlled ? { ...deleted, isControlled: true } : deleted),
      ]);
    });

    return this.getDetail(id);
  }

  /** Cấu hình đơn vị bán là lỗi dữ liệu client gửi (1002), khác với tham chiếu sai (1602). */
  private assertUnitConfig(units: ProductUnitRequest[], baseUnitId: string, productBarcode: string | null): void {
    const baseRows = units.filter((unit) => unit.isBaseUnit);
    if (baseRows.length !== 1) throw this.badRequest('Sản phẩm phải có đúng một đơn vị cơ bản');

    const baseRow = baseRows[0];
    if (baseRow.unitId !== baseUnitId) {
      throw this.badRequest('Đơn vị cơ bản phải nằm trong cấu hình đơn vị bán và khớp baseUnitId');
    }
    if (baseRow.conversionRate !== 1) throw this.badRequest('Đơn vị cơ bản phải có hệ số quy đổi bằng 1');

    const unitIds = units.map((unit) => unit.unitId);
    if (new Set(unitIds).size !== unitIds.length) {
      throw this.badRequest('Mỗi đơn vị chỉ được xuất hiện một lần trong cấu hình đơn vị bán');
    }

    const barcodes = [productBarcode, ...units.map((unit) => unit.barcode)].filter((barcode): barcode is string =>
      Boolean(barcode),
    );
    if (new Set(barcodes).size !== barcodes.length) {
      throw this.badRequest('Mã vạch của sản phẩm và các đơn vị bán không được trùng nhau');
    }
  }

  private async assertReferences(
    client: Prisma.TransactionClient,
    refs: { categoryId: string; manufacturerId: string | null; unitIds: string[] },
  ) {
    const category = await this.productRepository.findActiveCategory(client, refs.categoryId);
    if (!category) throw this.invalidReference('Nhóm sản phẩm không tồn tại hoặc đã ngừng hoạt động');

    if (refs.manufacturerId) {
      const manufacturer = await this.productRepository.findActiveManufacturer(client, refs.manufacturerId);
      if (!manufacturer) throw this.invalidReference('Hãng sản xuất không tồn tại hoặc đã ngừng hoạt động');
    }

    const wanted = [...new Set(refs.unitIds)];
    const found = await this.productRepository.findUnits(client, wanted);
    if (found.length !== wanted.length) {
      throw this.invalidReference('Đơn vị cơ bản hoặc đơn vị bán không tồn tại hoặc đã bị xoá');
    }
    return found;
  }

  private async assertBarcodesAvailable(
    client: Prisma.TransactionClient,
    barcodes: (string | null | undefined)[],
    exclude: { productId?: string; productUnitIds?: string[] } = {},
  ): Promise<void> {
    const wanted = barcodes.filter((barcode): barcode is string => Boolean(barcode));
    if (!wanted.length) return;

    const conflict = await this.productRepository.findBarcodeConflict(client, wanted, exclude);
    if (conflict) {
      const target = conflict.source === 'products' ? 'sản phẩm' : 'đơn vị bán';
      throw new ErrorException({
        code: ErrorCode.DUPLICATE_CODE,
        message: `Mã vạch ${conflict.barcode} đã được dùng ở ${target} khác`,
      });
    }
  }

  /**
   * Chỉ kiểm tra tham chiếu mà client thực sự đổi: sản phẩm đang trỏ tới nhóm/hãng đã chuyển INACTIVE
   * vẫn đọc và cập nhật được, miễn không đổi sang tham chiếu mới.
   */
  private async assertUpdatedReferences(
    client: Prisma.TransactionClient,
    dto: UpdateProductRequest,
    baseUnitId: string,
  ): Promise<void> {
    if (dto.categoryId !== undefined) {
      const category = await this.productRepository.findActiveCategory(client, dto.categoryId);
      if (!category) throw this.invalidReference('Nhóm sản phẩm không tồn tại hoặc đã ngừng hoạt động');
    }

    if (dto.manufacturerId !== undefined && dto.manufacturerId !== null) {
      const manufacturer = await this.productRepository.findActiveManufacturer(client, dto.manufacturerId);
      if (!manufacturer) throw this.invalidReference('Hãng sản xuất không tồn tại hoặc đã ngừng hoạt động');
    }

    if (dto.units !== undefined) {
      const wanted = [...new Set([baseUnitId, ...dto.units.map((unit) => unit.unitId)])];
      const found = await this.productRepository.findUnits(client, wanted);
      if (found.length !== wanted.length) {
        throw this.invalidReference('Đơn vị cơ bản hoặc đơn vị bán không tồn tại hoặc đã bị xoá');
      }
    }
  }

  private async assertUpdatedBarcodes(
    client: Prisma.TransactionClient,
    productId: string,
    dto: UpdateProductRequest,
  ): Promise<void> {
    const payloadBarcodes = [dto.barcode, ...(dto.units ?? []).map((unit) => unit.barcode)];
    const wanted = payloadBarcodes.filter((barcode): barcode is string => Boolean(barcode));
    if (!wanted.length) return;

    const ownRows = await this.productRepository.findUnitsForReconcile(client, productId);
    await this.assertBarcodesAvailable(client, wanted, {
      productId,
      productUnitIds: ownRows.map((row) => row.id),
    });
  }

  private toUpdateData(dto: UpdateProductRequest, callerId: string): Prisma.ProductUncheckedUpdateInput {
    const data: Prisma.ProductUncheckedUpdateInput = { updatedBy: callerId };
    if (dto.code !== undefined) data.code = dto.code;
    if (dto.barcode !== undefined) data.barcode = dto.barcode;
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.imageUrls !== undefined) data.imageUrls = dto.imageUrls;
    if (dto.categoryId !== undefined) data.categoryId = dto.categoryId;
    if (dto.manufacturerId !== undefined) data.manufacturerId = dto.manufacturerId;
    if (dto.baseUnitId !== undefined) data.baseUnitId = dto.baseUnitId;
    if (dto.dosageForm !== undefined) data.dosageForm = dto.dosageForm;
    if (dto.packagingSpec !== undefined) data.packagingSpec = dto.packagingSpec;
    if (dto.requiresPrescription !== undefined) data.requiresPrescription = dto.requiresPrescription;
    if (dto.indications !== undefined) data.indications = dto.indications;
    if (dto.dosageNote !== undefined) data.dosageNote = dto.dosageNote;
    if (dto.storageNote !== undefined) data.storageNote = dto.storageNote;
    if (dto.minStockLevel !== undefined) data.minStockLevel = dto.minStockLevel;
    if (dto.status !== undefined) data.status = dto.status;

    return { ...data, ...toExtraUpdateData(dto) };
  }

  /** Đường dùng gửi lên (khác null) phải tồn tại và chưa xoá. */
  private async assertRoute(client: Prisma.TransactionClient, routeId: string | null | undefined): Promise<void> {
    if (!routeId) return;
    if (!(await this.productRepository.findRoute(client, routeId))) {
      throw this.invalidReference('Đường dùng không tồn tại hoặc đã bị xoá');
    }
  }

  /**
   * Luật liên kết danh mục thuốc (chốt 2026-10-29): hàng DRUG tạo mới bắt buộc trỏ tới thuốc ACTIVE trong danh mục
   * CSDL Dược; hàng GOODS không được trỏ.
   */
  private async assertDrugOnCreate(
    client: Prisma.TransactionClient,
    type: ProductType,
    drugId: string | null | undefined,
  ): Promise<LinkedDrug | null> {
    if (type === ProductType.GOODS) {
      if (drugId) throw this.badRequest('Chỉ hàng loại thuốc mới liên kết danh mục thuốc');
      return null;
    }
    if (!drugId) throw this.invalidReference('Hàng loại thuốc phải chọn thuốc từ danh mục CSDL Dược');
    return this.assertActiveDrug(client, drugId);
  }

  /**
   * Khi sửa: hàng DRUG đã liên kết không được bỏ liên kết, và không được đổi sang thuốc khác khi đã phát sinh kho (sổ
   * kho, đơn bán cũ sẽ bị hiểu là thuốc mới). Hàng DRUG cũ chưa liên kết (tạo trước khi có danh mục) vẫn sửa được bình
   * thường và được gắn lần đầu — gửi `null` với nó là không đổi gì. Trả thuốc mới khi có gắn/đổi.
   */
  private async assertDrugOnUpdate(
    client: Prisma.TransactionClient,
    existing: { id: string; type: ProductType; drugId: string | null },
    drugId: string | null,
  ): Promise<LinkedDrug | null> {
    if (existing.type === ProductType.GOODS) {
      if (drugId) throw this.badRequest('Chỉ hàng loại thuốc mới liên kết danh mục thuốc');
      return null;
    }
    if (drugId === null) {
      if (existing.drugId) throw this.invalidReference('Hàng loại thuốc không được bỏ liên kết danh mục thuốc');
      return null;
    }
    const relinked = existing.drugId !== null && drugId !== existing.drugId;
    if (relinked && (await this.productRepository.hasInventoryHistory(client, existing.id))) {
      throw new ErrorException({
        code: ErrorCode.PRODUCT_HAS_STOCK,
        message: 'Sản phẩm đã phát sinh kho, không thể đổi sang thuốc khác trong danh mục',
      });
    }
    return this.assertActiveDrug(client, drugId);
  }

  /**
   * Giữ khoá `drug:<id>` TRƯỚC khi đọc: xoá thuốc MANUAL (`ManualDrugCatalogService.remove`) đếm hàng hoá dưới cùng
   * khoá, nên tạo / gắn / khôi phục hàng hoá vào thuốc vừa bị xoá không lọt qua giữa lúc đọc và lúc ghi. Khoá lấy sau
   * mọi khoá đầu transaction (product / mã vạch) như `assertNoDuplicatePack` - lấy lại trong cùng transaction vẫn được.
   */
  private async assertActiveDrug(client: Prisma.TransactionClient, drugId: string): Promise<LinkedDrug> {
    await lockAdvisoryKeys(client, [`drug:${drugId}`]);
    const drug = await this.productRepository.findActiveDrug(client, drugId);
    if (!drug) throw this.invalidReference('Thuốc không tồn tại hoặc đã ngừng lưu hành trong danh mục CSDL Dược');
    return drug;
  }

  /**
   * Hàng đã gắn thuốc: cờ kê đơn lấy theo danh mục — quầy bán đọc cờ này để đòi đơn, nên client không được ghi đè
   * thành giá trị khác (vd. thuốc kê đơn mà gửi `false`).
   */
  private prescriptionOf(drug: { isPrescription: boolean }, requested: boolean | undefined): boolean {
    if (requested !== undefined && requested !== drug.isPrescription) {
      const kind = drug.isPrescription ? 'thuốc kê đơn' : 'thuốc không kê đơn';
      throw this.badRequest(`Theo danh mục CSDL Dược đây là ${kind}, không sửa được cờ kê đơn`);
    }
    return drug.isPrescription;
  }

  /** Thuốc có `specialControlType > 0` trong danh mục quốc gia → hàng hoá luôn là thuốc kiểm soát. */
  private isControlledByCatalog(drug: { specialControlType: number }): boolean {
    return drug.specialControlType > 0;
  }

  /**
   * D3: cờ kiểm soát của hàng gắn thuốc thuộc danh mục kiểm soát đặc biệt bị KHOÁ ở bật — client gửi `false` thì từ
   * chối (rõ ràng hơn là lặng lẽ bỏ qua). Thuốc có `specialControlType = 0` thì cờ do dược sĩ tự quyết, không qua hàm này.
   */
  private controlledOf(drug: { specialControlType: number }, requested: boolean | undefined): true {
    if (requested === false) {
      throw this.badRequest(
        `Thuốc thuộc danh mục kiểm soát đặc biệt (mã ${drug.specialControlType}) — không bỏ được cờ kiểm soát`,
      );
    }
    return true;
  }

  /**
   * Chống trùng (chốt 2026-10-30): một thuốc có nhiều sản phẩm (mỗi quy cách một sản phẩm) nhưng không được hai sản phẩm
   * cùng bộ đơn vị `(đơn vị, tỉ lệ quy đổi)`. Khoá theo thuốc để hai ADMIN tạo cùng lúc vẫn chạy nối tiếp — lấy SAU mọi
   * khoá đầu transaction và không lấy thêm khoá nào sau nó, nên không tạo vòng chờ.
   */
  private async assertNoDuplicatePack(
    client: Prisma.TransactionClient,
    drugId: string,
    units: readonly { unitId: string; conversionRate: number }[],
    excludeProductId?: string,
  ): Promise<void> {
    await lockAdvisoryKeys(client, [`drug:${drugId}`]);
    const wanted = packKey(units);
    const twin = (await this.productRepository.findPacksByDrug(client, drugId, excludeProductId)).find(
      (pack) => packKey(pack.units) === wanted,
    );
    if (twin) {
      throw new ErrorException({
        code: ErrorCode.DUPLICATE_CODE,
        message: `Thuốc này đã có sản phẩm ${twin.code} cùng quy cách đơn vị`,
      });
    }
  }

  /** Vị trí gửi lên phải tồn tại (bỏ trùng trước khi kiểm). Trả danh sách đã bỏ trùng để ghi. */
  private async assertLocations(client: Prisma.TransactionClient, ids: string[]): Promise<string[]> {
    const wanted = [...new Set(ids)];
    if (!wanted.length) return wanted;
    const found = await this.productRepository.findLocations(client, wanted);
    if (found.length !== wanted.length) throw this.invalidReference('Vị trí không tồn tại hoặc đã bị xoá');
    return wanted;
  }

  /** Replace-all: dòng có trong payload được cập nhật hoặc kích hoạt lại, dòng vắng mặt bị xoá mềm. */
  private async replaceUnits(
    client: Prisma.TransactionClient,
    productId: string,
    units: ProductUnitRequest[],
    callerId: string,
  ): Promise<void> {
    const existingRows = await this.productRepository.findUnitsForReconcile(client, productId);
    const existingByUnitId = new Map(existingRows.map((row) => [row.unitId, row]));
    const unitInfo = new Map(
      (await this.productRepository.findUnits(client, [...new Set(units.map((unit) => unit.unitId))])).map((row) => [
        row.id,
        row,
      ]),
    );
    const wantedUnitIds = new Set(units.map((unit) => unit.unitId));
    await this.assertRatesUnchangedWhileInUse(client, productId, units, existingByUnitId);

    for (const unit of units) {
      const existingRow = existingByUnitId.get(unit.unitId);
      if (!existingRow) continue;

      const data: Prisma.ProductUnitUncheckedUpdateInput = {
        conversionRate: unit.conversionRate,
        salePrice: unit.salePrice,
        barcode: unit.barcode ?? null,
        isBaseUnit: unit.isBaseUnit ?? false,
        isDeleted: false,
        updatedBy: callerId,
      };
      if (unit.allowLooseSale !== undefined) data.allowLooseSale = unit.allowLooseSale;
      // Dòng chưa có mã thì lấy mã của đơn vị tính; mã đã ghép (kể cả ở màn ghép mã) giữ nguyên.
      if (!existingRow.nationalUnitCode) data.nationalUnitCode = unitInfo.get(unit.unitId)?.nationalUnitCode ?? null;
      // Mặc định ACTIVE chỉ dành cho dòng mới hoặc dòng vừa được kích hoạt lại; dòng đang hoạt động
      // mà client không gửi status thì giữ nguyên trạng thái cũ, tránh bật lại dòng INACTIVE ngoài ý muốn.
      if (unit.status !== undefined) data.status = unit.status;
      else if (existingRow.isDeleted) data.status = RecordStatus.ACTIVE;

      await this.productRepository.updateUnit(client, existingRow.id, data);
    }

    const toCreate = units.filter((unit) => !existingByUnitId.has(unit.unitId));
    if (toCreate.length) {
      await this.productRepository.createUnits(
        client,
        toCreate.map((unit) => ({
          productId,
          unitId: unit.unitId,
          conversionRate: unit.conversionRate,
          salePrice: unit.salePrice,
          barcode: unit.barcode ?? null,
          isBaseUnit: unit.isBaseUnit ?? false,
          allowLooseSale: unit.allowLooseSale ?? true,
          status: unit.status ?? RecordStatus.ACTIVE,
          nationalUnitCode: unitInfo.get(unit.unitId)?.nationalUnitCode ?? null,
          createdBy: callerId,
        })),
      );
    }

    const removedIds = existingRows
      .filter((row) => !row.isDeleted && !wantedUnitIds.has(row.unitId))
      .map((row) => row.id);
    await this.productRepository.softDeleteUnits(client, removedIds, callerId);
  }

  /**
   * Đổi quy cách (conversionRate) của dòng đơn vị đã có là đổi nghĩa của mọi giá/số liệu gắn với nó: bảng giá "90.000/hộp"
   * bỗng thành 90.000 cho 20 viên, tồn/phiếu nhập/đơn cũ ghi theo tỉ lệ cũ. Nên chặn khi sản phẩm đã có kho, dòng
   * đơn vị đã nằm trong bảng giá, hoặc đã bán — muốn quy cách khác thì thêm đơn vị mới (vd. "Hộp 20").
   */
  private async assertRatesUnchangedWhileInUse(
    client: Prisma.TransactionClient,
    productId: string,
    units: ProductUnitRequest[],
    existingByUnitId: Map<string, ProductUnitRow>,
  ): Promise<void> {
    const changed = units.flatMap((unit) => {
      const row = existingByUnitId.get(unit.unitId);
      return row && row.conversionRate !== unit.conversionRate ? [{ row, rate: unit.conversionRate }] : [];
    });
    if (!changed.length) return;

    const hasInventory = await this.productRepository.hasInventoryHistory(client, productId);
    const inUse = await this.productRepository.findUnitsInUse(
      client,
      changed.map(({ row }) => row.id),
    );
    for (const { row, rate } of changed) {
      const reasons = [
        hasInventory && 'tồn kho',
        inUse.priceBook.has(row.id) && 'bảng giá',
        inUse.sold.has(row.id) && 'đã bán',
      ].filter(Boolean);
      if (!reasons.length) continue;
      throw new ErrorException({
        code: hasInventory ? ErrorCode.PRODUCT_HAS_STOCK : ErrorCode.INVALID_DOCUMENT_STATE,
        message:
          `Không đổi được quy cách ${row.unit.name} (đang 1 = ${row.conversionRate}, muốn đổi thành ${rate}): ` +
          `sản phẩm đã có ${reasons.join(' / ')} — hãy thêm đơn vị mới (vd. '${row.unit.name} ${rate}') thay vì sửa`,
      });
    }
  }

  private notFound(): ErrorException {
    return new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Sản phẩm không tồn tại' });
  }

  private invalidReference(message: string): ErrorException {
    return new ErrorException({ code: ErrorCode.INVALID_REFERENCE, message });
  }

  private badRequest(message: string): ErrorException {
    return new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message });
  }
}

/** Bộ đơn vị dạng chuỗi so sánh được, không phụ thuộc thứ tự gửi. */
export function packKey(units: readonly { unitId: string; conversionRate: number }[]): string {
  return units
    .map((unit) => `${unit.unitId}:${unit.conversionRate}`)
    .sort()
    .join('|');
}

/**
 * Gắn thuốc lần đầu cho hàng cũ: điền chỉ định / liều / bảo quản từ danh mục vào ô đang trống — không ghi đè nội dung
 * ADMIN đã nhập, cũng không đè giá trị gửi kèm trong chính request.
 */
function prefillFromDrug(
  drug: LinkedDrug,
  dto: UpdateProductRequest,
  existing: { indications: string | null; dosageNote: string | null; storageNote: string | null },
): Prisma.ProductUncheckedUpdateInput {
  const data: Prisma.ProductUncheckedUpdateInput = {};
  if (dto.indications === undefined && existing.indications === null) data.indications = drug.indications;
  if (dto.dosageNote === undefined && existing.dosageNote === null) data.dosageNote = drug.dosage;
  if (dto.storageNote === undefined && existing.storageNote === null) data.storageNote = drug.storage;
  return data;
}

/** Có tham số lọc mới (hoặc `sortBy`) → dùng đường SQL đầy đủ của Danh mục hàng hoá. */
function usesCatalogFilters(query: ProductQuery): boolean {
  return query.sortBy !== undefined || PRODUCT_LIST_FILTER_KEYS.some((key) => query[key] !== undefined);
}

/** Lỗi unique đúng cột `code` của sản phẩm (không phải mã vạch). */
function isCodeConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const target = error.meta?.target;
  // So khớp CHÍNH XÁC: `products_barcode_key` chứa chuỗi con "code" nhưng không phải unique của cột mã hàng.
  if (Array.isArray(target)) return target.includes('code');
  return target === 'code' || target === 'products_code_key';
}
