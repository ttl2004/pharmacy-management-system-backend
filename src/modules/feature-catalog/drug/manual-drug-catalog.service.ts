import { Injectable } from '@nestjs/common';
import { Drug, DrugSource, Prisma } from '@prisma/client';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { CatalogTransactions } from '../catalog-transactions';
import type { ManualDrugInput } from '../drug-leaflet/dtos/manual-drug.request';
import { LeafletAttachService } from '../drug-leaflet/leaflet-attach.service';
import { ManualDrugWriter, toLeafletFields } from '../drug-leaflet/manual-drug.writer';
import { RegistrationDuplicateChecker } from '../drug-leaflet/registration-duplicate.checker';
import { DrugService } from './drug.service';
import { CreateManualDrugRequest } from './dtos/create-manual-drug.request';

/**
 * Thêm / sửa / xoá thuốc MANUAL trong danh mục (thuốc DQG chỉ đồng bộ ghi). Đây là đường ghi DUY NHẤT của thuốc
 * MANUAL: nhập từ ảnh tờ HDSD chỉ điền form, lưu vẫn đi qua `create` kèm `leafletDraftId`.
 */
@Injectable()
export class ManualDrugCatalogService {
  constructor(
    private readonly transactions: CatalogTransactions,
    private readonly drugWriter: ManualDrugWriter,
    private readonly duplicates: RegistrationDuplicateChecker,
    private readonly leaflets: LeafletAttachService,
    private readonly drugService: DrugService,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * Một transaction: khoá bản nháp (nếu có) -> khoá + kiểm trùng số đăng ký -> tạo thuốc mới hoặc ghi đè thuốc MANUAL
   * trùng (chỉ khi gửi `resolution` OVERWRITE_MANUAL) -> gắn tờ HDSD đã duyệt thành version, nháp SAVED. Trùng thuốc DQG
   * luôn bị từ chối (1616); muốn giữ tờ HDSD thì gắn qua `POST /drug-leaflet-draft/:id/attach`.
   */
  async create(dto: CreateManualDrugRequest, actor: RequestActor): ReturnType<DrugService['getDetail']> {
    const { leafletDraftId, resolution, ...input } = dto;

    const drugId = await this.transactions.write([], async (tx) => {
      if (leafletDraftId) await this.leaflets.assertAttachable(tx, leafletDraftId);

      await this.duplicates.lock(tx, input.registrationNumber);
      const found = await this.duplicates.find(tx, input.registrationNumber);
      // `resolution` chỉ có OVERWRITE_MANUAL (DTO chặn loại khác); trùng thuốc DQG luôn bị từ chối.
      const decision = this.duplicates.decide(found, resolution);
      const drug =
        decision.type === 'OVERWRITE_MANUAL'
          ? await this.drugWriter.update(tx, decision.drugId, input, actor)
          : await this.drugWriter.create(tx, input, actor);

      if (leafletDraftId) {
        await this.leaflets.attachInTx(tx, {
          draftId: leafletDraftId,
          drugId: drug.id,
          final: toLeafletFields(input),
          actor,
        });
      }
      return drug.id;
    });

    if (leafletDraftId) this.leaflets.runFollowUp(leafletDraftId);
    return this.drugService.getDetail(drugId);
  }

  /** Sửa thuốc MANUAL. Đổi số đăng ký trùng thuốc khác (DQG hay MANUAL) thì từ chối (1616/1617), không gộp. */
  async update(id: string, dto: ManualDrugInput, actor: RequestActor): ReturnType<DrugService['getDetail']> {
    await this.transactions.write([], async (tx) => {
      // Kiểm nguồn trước kiểm trùng: sửa nhầm thuốc DQG phải nhận 1618, không phải lỗi trùng số đăng ký.
      await this.assertManualDrug(tx, id, 'Thuốc thuộc danh mục CSDL Dược, chỉ cập nhật bằng đồng bộ');
      await this.duplicates.lock(tx, dto.registrationNumber);
      this.duplicates.decide(await this.duplicates.find(tx, dto.registrationNumber, id));
      // Writer chặn thuốc DQG (1618) / không tồn tại (1600) và đồng bộ cờ kê đơn/kiểm soát của hàng hoá gắn thuốc.
      await this.drugWriter.update(tx, id, dto, actor);
    });
    return this.drugService.getDetail(id);
  }

  /** Xoá mềm thuốc MANUAL; còn hàng hoá chưa xoá dùng thuốc thì từ chối (DRUG_IN_USE). */
  async remove(id: string, actor: RequestActor): Promise<{ success: true }> {
    await this.transactions.write([], async (tx) => {
      // Cùng khoá với writer và `ProductService.assertActiveDrug`: tạo / gắn hàng hoá vào thuốc này chạy nối tiếp với
      // lần xoá, không chen vào giữa lúc đếm và xoá.
      await lockAdvisoryKeys(tx, [`drug:${id}`]);
      const drug = await this.assertManualDrug(tx, id, 'Thuốc thuộc danh mục CSDL Dược, không xoá được');
      const productCount = await tx.product.count({ where: { drugId: id, isDeleted: false } });
      if (productCount > 0) {
        throw new ErrorException({
          code: ErrorCode.DRUG_IN_USE,
          message: `Thuốc đang dùng cho ${productCount} hàng hoá, không xoá được`,
          details: { productCount },
        });
      }
      await tx.drug.update({
        where: { id },
        data: { isDeleted: true, updatedAt: new Date(), updatedBy: actor.user.userId },
      });
      await this.audit.record(tx, auditActorOf(actor), [
        { event: 'DRUG.DELETED', entityType: 'drugs', entityId: id, entityLabel: drug.code, branchIds: [] },
      ]);
    });
    return { success: true };
  }

  /** Thuốc chưa xoá và là MANUAL; không có -> 1600, là DQG -> 1618 với `dqgMessage`. */
  private async assertManualDrug(tx: Prisma.TransactionClient, id: string, dqgMessage: string): Promise<Drug> {
    const drug = await tx.drug.findFirst({ where: { id, isDeleted: false } });
    if (!drug) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Thuốc không tồn tại' });
    if (drug.source !== DrugSource.MANUAL) {
      throw new ErrorException({ code: ErrorCode.DRUG_NOT_MANUAL, message: dqgMessage });
    }
    return drug;
  }
}
