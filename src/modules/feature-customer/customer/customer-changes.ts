import type { Customer, Prisma } from '@prisma/client';
import { CUSTOMER_AUDIT_ENTITY } from '../core/customer.constants';
import type { CreateCustomerRequest, UpdateCustomerRequest } from './dtos/customer.request';

/** Trường chỉ ghi TÊN vào nhật ký (`metadata.changedFields`), không ghi giá trị: dữ liệu cá nhân, nhật ký là vĩnh viễn. */
const TEXT_FIELDS = ['name', 'email', 'address', 'ward', 'province', 'companyName', 'taxCode', 'idNumber'] as const;

const dateFromDateOnly = (value: string | null | undefined): Date | null =>
  value ? new Date(`${value}T00:00:00.000Z`) : null;

/** Cột của khách mới từ DTO tạo (chưa có `code` và `createdBy`: service điền). */
export function buildCustomerCreateData(
  dto: CreateCustomerRequest,
): Omit<Prisma.CustomerUncheckedCreateInput, 'code' | 'createdBy'> {
  return {
    name: dto.name,
    phone: dto.phone,
    email: dto.email ?? null,
    birthday: dateFromDateOnly(dto.birthday),
    gender: dto.gender === 'male' ? 'MALE' : dto.gender === 'female' ? 'FEMALE' : null,
    address: dto.address ?? null,
    ward: dto.ward ?? null,
    province: dto.province ?? null,
    type: dto.type === 'company' ? 'COMPANY' : 'INDIVIDUAL',
    companyName: dto.companyName ?? null,
    taxCode: dto.taxCode ?? null,
    idNumber: dto.idNumber ?? null,
  };
}

const dateOnly = (date: Date | null): string | null => (date ? date.toISOString().slice(0, 10) : null);

export interface CustomerChanges {
  data: Prisma.CustomerUncheckedUpdateInput;
  /** Tên các trường đổi (không gồm `phone`: đổi SĐT có sự kiện riêng). */
  changedFields: string[];
  phoneChanged: boolean;
}

/** So `dto` với bản ghi hiện có: chỉ trường được gửi VÀ khác giá trị cũ mới vào `data`. */
export function buildCustomerChanges(existing: Customer, dto: UpdateCustomerRequest): CustomerChanges {
  // Gán theo tên trường động nên dùng Record rồi ép kiểu một lần ở cuối (mọi giá trị đã đúng kiểu cột).
  const data: Record<string, unknown> = {};
  const changedFields: string[] = [];
  const mark = (field: string) => changedFields.push(field);

  if (dto.code !== undefined && dto.code !== existing.code) {
    data.code = dto.code;
    mark('code');
  }
  for (const field of TEXT_FIELDS) {
    const value = dto[field];
    if (value !== undefined && value !== existing[field]) {
      data[field] = value;
      mark(field);
    }
  }
  if (dto.birthday !== undefined && dto.birthday !== dateOnly(existing.birthday)) {
    data.birthday = dateFromDateOnly(dto.birthday);
    mark('birthday');
  }
  if (dto.gender !== undefined) {
    const gender = dto.gender === null ? null : dto.gender === 'male' ? 'MALE' : 'FEMALE';
    if (gender !== existing.gender) {
      data.gender = gender;
      mark('gender');
    }
  }
  if (dto.type !== undefined) {
    const type = dto.type === 'company' ? 'COMPANY' : 'INDIVIDUAL';
    if (type !== existing.type) {
      data.type = type;
      mark('type');
    }
  }

  const phoneChanged = dto.phone !== undefined && dto.phone !== existing.phone;
  if (phoneChanged) data.phone = dto.phone;
  return { data: data as Prisma.CustomerUncheckedUpdateInput, changedFields, phoneChanged };
}

/** Nhãn, phạm vi và từ khoá tìm kiếm (chỉ mã, không tên/SĐT) của một dòng nhật ký về khách. */
export function customerAuditBase(customer: Pick<Customer, 'id' | 'code'>, branchIds: readonly string[]) {
  return {
    entityType: CUSTOMER_AUDIT_ENTITY.CUSTOMER,
    entityId: customer.id,
    entityLabel: customer.code,
    branchIds,
    searchTerms: [customer.code],
  };
}
