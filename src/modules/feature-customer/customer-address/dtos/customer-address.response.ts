import type { CustomerAddress } from '@prisma/client';

/** Khớp contract FE `customerAddressSchema`. */
export interface CustomerAddressDto {
  id: string;
  customerId: string;
  label: string;
  receiverName: string;
  phone: string;
  address: string;
  province: string;
  ward: string;
  createdAt: string;
}

export function toCustomerAddressDto(row: CustomerAddress): CustomerAddressDto {
  return {
    id: row.id,
    customerId: row.customerId,
    label: row.label,
    receiverName: row.receiverName,
    phone: row.phone,
    address: row.address,
    province: row.province,
    ward: row.ward,
    createdAt: row.createdAt.toISOString(),
  };
}
