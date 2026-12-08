import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';

/** Khoá "liều dùng, cách dùng" trong `finalFields` của tờ HDSD (cùng khoá corpus RAG dùng). */
const LEAFLET_DOSAGE_KEY = 'lieu_dung_cach_dung';

/** Đoạn liều dùng của thuốc cho từng hàng hoá: `Drug.dosage`, rỗng thì lùi về tờ HDSD mới nhất đã gắn. */
@Injectable()
export class OrderGuidanceDosageRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Chỉ giữ hàng hoá chưa bị xoá mềm (hàng đã bán rồi bị xoá không còn tra được tương tác). */
  async findLiveProductIds(productIds: string[]): Promise<string[]> {
    if (!productIds.length) return [];
    const rows = await this.prisma.product.findMany({
      where: { id: { in: productIds }, isDeleted: false },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** productId -> đoạn liều (chỉ có khoá khi thuốc có nội dung khác rỗng). Hàng thường (không gắn thuốc) không có khoá. */
  async findDosageByProductIds(productIds: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (!productIds.length) return result;

    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds }, drugId: { not: null } },
      select: {
        id: true,
        drug: {
          select: {
            dosage: true,
            leafletVersions: {
              where: { finalFields: { not: Prisma.DbNull } },
              orderBy: { version: { sort: 'desc', nulls: 'last' } },
              take: 1,
              select: { finalFields: true },
            },
          },
        },
      },
    });

    for (const product of products) {
      const fromDrug = product.drug?.dosage?.trim();
      const fields = product.drug?.leafletVersions[0]?.finalFields as Record<string, unknown> | null | undefined;
      const rawLeaflet = fields?.[LEAFLET_DOSAGE_KEY];
      const fromLeaflet = typeof rawLeaflet === 'string' ? rawLeaflet.trim() : '';
      const text = fromDrug || fromLeaflet;
      if (text) result.set(product.id, text);
    }
    return result;
  }
}
