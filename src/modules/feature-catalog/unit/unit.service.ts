import { Injectable } from '@nestjs/common';
import { Unit } from '@prisma/client';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { RequestActor } from 'src/common/decorators/current-actor.decorator';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { rethrowDuplicate } from 'src/common/exceptions/prisma-error';
import { ErrorCode } from 'src/common/types/error-code';
import { auditActorOf } from 'src/providers/audit-log/audit-actor';
import { diffFields, pickAuditFields } from 'src/providers/audit-log/audit-diff';
import { AuditLogService } from 'src/providers/audit-log/audit-log.service';
import { AbstractBaseService } from 'src/providers/abstract-base/abstract-base.service';
import { BaseWhere } from 'src/providers/abstract-base/repositories/abstract-base.repository';
import { CreateUnitRequest, UpdateUnitRequest } from './dtos/unit.request';
import { UnitQuery } from './dtos/unit.query';
import { UnitRepository } from './repositories/unit.repository';

const AUDITED_FIELDS = ['code', 'name', 'note'] as const;

/** Danh mục dùng chung toàn chuỗi → `branchIds: []`. Từ khoá tìm kiếm: mã + tên (D8). */
function auditBase(unit: Pick<Unit, 'id' | 'code' | 'name'>) {
  return {
    entityType: 'units',
    entityId: unit.id,
    entityLabel: unit.code,
    branchIds: [],
    searchTerms: [unit.code, unit.name],
  };
}

@Injectable()
export class UnitService extends AbstractBaseService<Unit> {
  constructor(
    private readonly unitRepository: UnitRepository,
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {
    super(unitRepository);
  }

  async list(query: UnitQuery) {
    const filter: BaseWhere<Unit> = {};

    return this.unitRepository.findManyWithPagination(filter, {
      page: query.page,
      limit: query.limit,
      sort: query.sort,
      search: query.search,
      searchFields: ['code', 'name'],
    });
  }

  async getDetail(id: string): Promise<Unit> {
    const unit = await this.unitRepository.findOne({ id });
    if (!unit) throw this.notFound();
    return unit;
  }

  async create(dto: CreateUnitRequest, actor: RequestActor): Promise<Unit> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await this.unitRepository.create(
          { code: dto.code, name: dto.name, note: dto.note ?? null, createdBy: actor.user.userId },
          tx,
        );
        await this.audit.record(tx, auditActorOf(actor), [
          { event: 'UNIT.CREATED', ...auditBase(created), after: pickAuditFields(created, AUDITED_FIELDS) },
        ]);
        return created;
      });
    } catch (error) {
      rethrowDuplicate(error);
    }
  }

  async update(id: string, dto: UpdateUnitRequest, actor: RequestActor): Promise<Unit> {
    if (Object.keys(dto).length === 0) throw this.badRequest('Cần gửi ít nhất một trường để cập nhật');

    const existing = await this.unitRepository.findOne({ id });
    if (!existing) throw this.notFound();

    const data: Partial<Unit> = { updatedBy: actor.user.userId };
    if (dto.code !== undefined) data.code = dto.code;
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.note !== undefined) data.note = dto.note;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const updated = await this.unitRepository.update({ id }, data, undefined, tx);
        if (!updated) throw this.notFound();

        const diff = diffFields(existing, data, AUDITED_FIELDS);
        if (diff) {
          await this.audit.record(tx, auditActorOf(actor), [
            { event: 'UNIT.UPDATED', ...auditBase({ ...existing, ...data }), before: diff.before, after: diff.after },
          ]);
        }
        return updated;
      });
    } catch (error) {
      rethrowDuplicate(error);
    }
  }

  /** Ghép / gỡ mã CSDL Dược; mã phải thuộc đơn vị quốc gia đang dùng. Không động tới `product_units` đã ghép. */
  async setNationalCode(id: string, nationalUnitCode: string | null, actor: RequestActor): Promise<Unit> {
    const existing = await this.unitRepository.findOne({ id });
    if (!existing) throw this.notFound();
    if (existing.nationalUnitCode === nationalUnitCode) return existing;

    if (nationalUnitCode !== null) {
      const national = await this.prisma.nationalUnit.findUnique({
        where: { code: nationalUnitCode },
        select: { isActive: true },
      });
      if (!national?.isActive) {
        throw new ErrorException({
          code: ErrorCode.INVALID_REFERENCE,
          message: 'Mã đơn vị CSDL Dược không tồn tại hoặc đã ngừng sử dụng',
        });
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await this.unitRepository.update({ id }, { nationalUnitCode, updatedBy: actor.user.userId }, undefined, tx);
      if (!updated) throw this.notFound();
      await this.audit.record(tx, auditActorOf(actor), [
        {
          event: 'UNIT.UPDATED',
          ...auditBase(existing),
          before: { nationalUnitCode: existing.nationalUnitCode },
          after: { nationalUnitCode },
        },
      ]);
      return updated;
    });
  }

  async remove(id: string, actor: RequestActor): Promise<{ success: true }> {
    const existing = await this.unitRepository.findOne({ id });
    if (!existing) throw this.notFound();

    if ((await this.unitRepository.countBaseProducts(id)) > 0) {
      throw new ErrorException({
        code: ErrorCode.INVALID_REFERENCE,
        message: 'Không thể xoá đơn vị đang là đơn vị cơ bản của sản phẩm',
      });
    }
    if ((await this.unitRepository.countProductUnits(id)) > 0) {
      throw new ErrorException({
        code: ErrorCode.INVALID_REFERENCE,
        message: 'Không thể xoá đơn vị đang được cấu hình đơn vị bán của sản phẩm tham chiếu',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      const deleted = await this.unitRepository.softDelete({ id }, tx);
      if (!deleted) throw this.notFound();
      await this.audit.record(tx, auditActorOf(actor), [
        { event: 'UNIT.DELETED', ...auditBase(existing), before: pickAuditFields(existing, AUDITED_FIELDS) },
      ]);
    });

    return { success: true };
  }

  private notFound(): ErrorException {
    return new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Đơn vị tính không tồn tại' });
  }

  private badRequest(message: string): ErrorException {
    return new ErrorException({ code: ErrorCode.HTTP_BAD_REQUEST, message });
  }
}
