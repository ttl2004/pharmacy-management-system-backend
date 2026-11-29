import { Injectable, Logger } from '@nestjs/common';
import { Drug, DrugSource, Prisma } from '@prisma/client';
import { lockAdvisoryKeys } from 'src/common/databases/advisory-lock';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { CatalogTransactions } from '../catalog-transactions';
import { DrugLeafletFollowUpService } from '../drug-leaflet/drug-leaflet-follow-up.service';
import type { ManualDrugInput } from '../drug-leaflet/dtos/manual-drug.request';
import { ManualDrugWriter, toLeafletFields } from '../drug-leaflet/manual-drug.writer';
import { toFinalFields } from '../drug-leaflet/ocr-field-mapping';
import { RegistrationDuplicateChecker } from '../drug-leaflet/registration-duplicate.checker';
import { DrugLeafletDraftRepository } from '../drug-leaflet/repositories/drug-leaflet-draft.repository';
import { DrugService } from './drug.service';
import { CreateManualDrugRequest } from './dtos/create-manual-drug.request';

/**
 * Thêm / sửa / xoá thuốc MANUAL trong danh mục (thuốc DQG chỉ đồng bộ ghi). Đây là đường ghi DUY NHẤT của thuốc
 * MANUAL: nhập từ ảnh tờ HDSD chỉ điền form, lưu vẫn đi qua `create` kèm `leafletDraftId`.
 */
@Injectable()
export class ManualDrugCatalogService {
  private readonly logger = new Logger(ManualDrugCatalogService.name);

  constructor(
    private readonly transactions: CatalogTransactions,
    private readonly drugWriter: ManualDrugWriter,
    private readonly duplicates: RegistrationDuplicateChecker,
    private readonly drafts: DrugLeafletDraftRepository,
    private readonly followUp: DrugLeafletFollowUpService,
    private readonly drugService: DrugService,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * Một transaction: khoá bản nháp (nếu có) -> khoá + kiểm trùng số đăng ký -> tạo thuốc mới hoặc ghi đè thuốc MANUAL
   * trùng (chỉ khi gửi `resolution` OVERWRITE_MANUAL) -> đánh dấu bản nháp SAVED. Trùng thuốc DQG luôn bị từ chối (1616).
   */
  async create(dto: CreateManualDrugRequest, actor: RequestActor): Promise<Drug> {
    const { leafletDraftId, rating, resolution, ...input } = dto;
    const callerId = actor.user.userId;

    const drugId = await this.transactions.write([], async (tx) => {
      if (leafletDraftId) await this.assertDraftSavable(tx, leafletDraftId);

      await this.duplicates.lock(tx, input.registrationNumber);
      const found = await this.duplicates.find(tx, input.registrationNumber);
      // `resolution` chỉ có OVERWRITE_MANUAL (DTO chặn loại khác); trùng thuốc DQG luôn bị từ chối.
      const decision = this.duplicates.decide(found, resolution);
      const drug =
        decision.type === 'OVERWRITE_MANUAL'
          ? await this.drugWriter.update(tx, decision.drugId, input, actor)
          : await this.drugWriter.create(tx, input, actor);

      if (leafletDraftId) {
        const feedbackPayload = { rating, final_fields: toFinalFields(toLeafletFields(input)) };
        await this.drafts.markSaved(tx, leafletDraftId, {
          productId: null,
          drugId: drug.id,
          savedAt: new Date(),
          savedBy: callerId,
          updatedBy: callerId,
          feedbackPayload: feedbackPayload as Prisma.InputJsonValue,
        });
      }
      return drug.id;
    });

    // Sau commit, ngoài transaction: sao ảnh HDSD + gửi feedback chạy nền; lỗi chỉ ghi log, cron 15 phút thử lại.
    if (leafletDraftId) {
      void this.followUp.run(leafletDraftId).catch((error: unknown) => {
        this.logger.warn(`Việc sau lưu bản nháp ${leafletDraftId} lỗi, cron sẽ thử lại: ${String(error)}`);
      });
    }
    return this.drugService.getDetail(drugId);
  }

  /** Sửa thuốc MANUAL. Đổi số đăng ký trùng thuốc khác (DQG hay MANUAL) thì từ chối (1616/1617), không gộp. */
  async update(id: string, dto: ManualDrugInput, actor: RequestActor): Promise<Drug> {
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

  /** Khoá dòng bản nháp trước mọi việc ghi: lần lưu thứ hai chờ ở đây rồi thấy SAVED (1614). */
  private async assertDraftSavable(tx: Prisma.TransactionClient, draftId: string): Promise<void> {
    const draft = await this.drafts.lockForSave(tx, draftId);
    if (!draft) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Bản nháp không tồn tại' });
    if (draft.status === 'SAVED' || draft.status === 'DISCARDED') {
      throw new ErrorException({ code: ErrorCode.DRUG_LEAFLET_DRAFT_CLOSED, message: 'Bản nháp đã được lưu hoặc đã bỏ' });
    }
    if (draft.status !== 'READY') {
      throw new ErrorException({
        code: ErrorCode.DRUG_LEAFLET_DRAFT_NOT_READY,
        message: 'Bản nháp chưa đọc xong hoặc đọc lỗi, chưa lưu được',
      });
    }
  }
}
