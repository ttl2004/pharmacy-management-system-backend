import { Injectable } from '@nestjs/common';
import { Drug, Prisma } from '@prisma/client';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { AbstractBaseService } from 'src/providers/abstract-base/abstract-base.service';
import { BaseWhere } from 'src/providers/abstract-base/repositories/abstract-base.repository';
import { DrugQuery } from './dtos/drug.query';
import { DrugRepository } from './repositories/drug.repository';

/**
 * Hàng hoá đang dùng thuốc này — ADMIN thấy ngay thuốc đã có những quy cách nào trước khi tạo thêm (đi cùng câu truy vấn
 * danh sách, không thêm API). `_count.packagings` = 0 là thuốc CSDL chưa có quy cách đóng gói (hàng vẫn lưu được nhưng dòng
 * không gửi CSDL Dược được) — form hàng hoá dùng để cảnh báo.
 */
const LINKED_PRODUCTS = {
  products: {
    where: { isDeleted: false },
    orderBy: { code: 'asc' },
    select: { id: true, code: true, name: true, packagingSpec: true, status: true },
  },
  _count: { select: { packagings: true } },
} satisfies Prisma.DrugInclude;

@Injectable()
export class DrugService extends AbstractBaseService<Drug> {
  constructor(private readonly drugRepository: DrugRepository) {
    super(drugRepository);
  }

  async list(query: DrugQuery) {
    const filter: BaseWhere<Drug> = {};
    if (query.status) filter.status = query.status;
    if (query.isPrescription !== undefined) filter.isPrescription = query.isPrescription;
    if (query.source) filter.source = query.source;

    return this.drugRepository.findManyWithPagination(filter, {
      page: query.page,
      limit: query.limit,
      sort: query.sort ?? 'name:asc',
      search: query.search,
      searchFields: ['code', 'name', 'ingredients', 'registrationNumber'],
      relations: LINKED_PRODUCTS,
    });
  }

  async getDetail(id: string): Promise<Drug> {
    const drug = await this.drugRepository.findOne({ id }, { relations: LINKED_PRODUCTS });
    if (!drug) throw new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Thuốc không tồn tại' });
    return drug;
  }
}
