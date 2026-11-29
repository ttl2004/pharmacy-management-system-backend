import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/common/databases/prisma.service';
import { foldVn } from 'src/common/utils/vn-fold.util';

export interface NationalUnitView {
  code: string;
  name: string;
  isActive: boolean;
  syncedAt: Date;
  mappedUnits: { id: string; name: string }[];
  /** Số thuốc có mã này trong quy cách đóng gói. */
  drugCount: number;
}

@Injectable()
export class NationalUnitService {
  constructor(private readonly prisma: PrismaService) {}

  /** Toàn bộ đơn vị quốc gia (không phân trang); mặc định chỉ đơn vị đang dùng. */
  async list(includeInactive: boolean): Promise<NationalUnitView[]> {
    const [national, units, counts] = await Promise.all([
      this.prisma.nationalUnit.findMany({
        where: includeInactive ? {} : { isActive: true },
        orderBy: { code: 'asc' },
      }),
      this.prisma.unit.findMany({
        where: { isDeleted: false, nationalUnitCode: { not: null } },
        select: { id: true, name: true, nationalUnitCode: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.$queryRaw<{ code: string; count: number }[]>`
        SELECT "nationalUnitCode" AS "code", COUNT(DISTINCT "drugId")::int AS "count"
        FROM "drug_packagings" GROUP BY "nationalUnitCode"`,
    ]);
    const countByCode = new Map(counts.map((c) => [c.code, c.count]));
    return national.map((item) => ({
      code: item.code,
      name: item.name,
      isActive: item.isActive,
      syncedAt: item.syncedAt,
      mappedUnits: units.filter((u) => u.nationalUnitCode === item.code).map((u) => ({ id: u.id, name: u.name })),
      drugCount: countByCode.get(item.code) ?? 0,
    }));
  }

  /**
   * Gợi ý ghép mã cho mọi đơn vị chưa xoá. Tên chuẩn hoá (bỏ dấu, lowercase): bằng tên quốc gia, hoặc bắt đầu bằng
   * tên quốc gia + khoảng trắng (`hop 5 vi` -> `hop`); nhiều tên khớp thì lấy tên quốc gia dài nhất.
   */
  async suggestions() {
    const [national, units] = await Promise.all([
      this.prisma.nationalUnit.findMany({ where: { isActive: true }, select: { code: true, name: true } }),
      this.prisma.unit.findMany({
        where: { isDeleted: false },
        select: { id: true, code: true, name: true, nationalUnitCode: true },
        orderBy: { name: 'asc' },
      }),
    ]);
    // Tên dài trước để gặp khớp dài nhất đầu tiên.
    const candidates = national
      .map((item) => ({ code: item.code, name: foldVn(item.name) }))
      .filter((item) => item.name)
      .sort((a, b) => b.name.length - a.name.length);

    return units.map((unit) => {
      const name = foldVn(unit.name);
      const match = candidates.find((item) => name === item.name || name.startsWith(`${item.name} `));
      return {
        unitId: unit.id,
        unitCode: unit.code,
        unitName: unit.name,
        nationalUnitCode: unit.nationalUnitCode,
        suggestedCode: match?.code ?? null,
      };
    });
  }
}
