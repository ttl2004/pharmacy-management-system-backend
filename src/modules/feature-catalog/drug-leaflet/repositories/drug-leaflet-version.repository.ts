import { Injectable } from '@nestjs/common';
import { DrugLeafletVersion, Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';

const LATEST_APPROVAL_FIRST = [{ approvedAt: 'desc' }, { id: 'desc' }] satisfies Prisma.DrugLeafletVersionOrderByWithRelationInput[];

/** Truy cập bảng `drug_leaflet_versions` (bản duyệt bất biến, không có xoá mềm). */
@Injectable()
export class DrugLeafletVersionRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Lần duyệt mới nhất của một bản nháp. */
  findLatestByDraft(draftId: string, db: Prisma.TransactionClient = this.prisma): Promise<DrugLeafletVersion | null> {
    return db.drugLeafletVersion.findFirst({ where: { draftId }, orderBy: LATEST_APPROVAL_FIRST });
  }

  /** Các version của một thuốc, mới nhất trước. */
  listByDrug(drugId: string): Promise<DrugLeafletVersion[]> {
    return this.prisma.drugLeafletVersion.findMany({ where: { drugId }, orderBy: { version: 'desc' } });
  }

  /** Version đã gắn thuốc; bản duyệt chưa gắn không đọc được qua đường này. */
  findAttached(id: string): Promise<DrugLeafletVersion | null> {
    return this.prisma.drugLeafletVersion.findFirst({ where: { id, drugId: { not: null } } });
  }

  async latestNumberOfDrug(drugId: string): Promise<number> {
    const { _max } = await this.prisma.drugLeafletVersion.aggregate({ where: { drugId }, _max: { version: true } });
    return _max.version ?? 0;
  }

  /**
   * Ghi kết quả job trích field. Chỉ khi bản nháp vẫn đợi đúng job đó (chưa bị duyệt lại): cập nhật nháp trước để giữ
   * khoá dòng, rồi ghi vào lần duyệt mới nhất nếu còn trống.
   */
  async completeFields(draftId: string, fieldExtractionId: string, result: Prisma.InputJsonValue): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.drugLeafletDraft.updateMany({
        where: { id: draftId, status: 'APPROVED', fieldStatus: 'PENDING', fieldExtractionId },
        data: { fieldStatus: 'DONE', fieldError: null, updatedAt: new Date() },
      });
      if (!claimed.count) return;
      const latest = await this.findLatestByDraft(draftId, tx);
      if (!latest) return;
      await tx.drugLeafletVersion.updateMany({
        where: { id: latest.id, extractedFields: { equals: Prisma.DbNull } },
        data: { extractedFields: result },
      });
    });
  }
}
