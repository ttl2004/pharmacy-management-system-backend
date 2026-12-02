import type { Branch, CustomerGroup } from '@prisma/client';

export type CustomerGroupRow = CustomerGroup & { branch: Pick<Branch, 'name'> };

/** Khớp contract FE `{ id, name, note }`; thêm `branchId`/`branchName` để ADMIN xem nhiều chi nhánh phân biệt được nhóm cùng tên. */
export interface CustomerGroupDto {
  id: string;
  name: string;
  note: string;
  branchId: string;
  branchName: string;
}

export function toCustomerGroupDto(row: CustomerGroupRow): CustomerGroupDto {
  return { id: row.id, name: row.name, note: row.note ?? '', branchId: row.branchId, branchName: row.branch.name };
}
