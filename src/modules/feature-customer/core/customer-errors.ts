import { ConflictException } from '@nestjs/common';
import type { Customer } from '@prisma/client';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';

/** Khách không có, đã xoá, hoặc nằm ngoài phạm vi chi nhánh: cùng một lỗi để không lộ khách có tồn tại hay không. */
export function customerNotFound(): ErrorException {
  return new ErrorException({ code: ErrorCode.RECORD_NOT_FOUND, message: 'Khách hàng không tồn tại' });
}

/**
 * 409: SĐT đã thuộc một khách trong pool chung. `details` cho FE hiện khách đó để nhân viên xác nhận rồi gắn vào chi
 * nhánh. Khách đã xoá mềm / ngừng hoạt động vẫn giữ SĐT nên cũng vào đây, kèm cờ `isDeleted` / `isActive`.
 */
export function customerPhoneExists(customer: Pick<Customer, 'id' | 'code' | 'name' | 'status' | 'isDeleted'>) {
  const state = customer.isDeleted ? ' (đã xoá)' : customer.status === 'INACTIVE' ? ' (đã ngừng hoạt động)' : '';
  return new ConflictException({
    code: ErrorCode.CUSTOMER_PHONE_EXISTS,
    message: `SĐT đã thuộc khách hàng ${customer.code}${state}`,
    details: {
      id: customer.id,
      code: customer.code,
      name: customer.name,
      isActive: customer.status === 'ACTIVE',
      isDeleted: customer.isDeleted,
    },
  });
}

/** 409: khách đã có đơn hoặc bệnh sử nên không xoá được, chỉ ngừng hoạt động (bệnh sử là bảng chỉ thêm, FK Restrict). */
export function customerInUse(orderCount: number, healthRecordCount = 0) {
  const usage =
    orderCount > 0 ? `${orderCount} đơn hàng` : `${healthRecordCount} bản bệnh sử`;
  return new ConflictException({
    code: ErrorCode.CUSTOMER_IN_USE,
    message: `Khách hàng đã có ${usage}, không thể xoá - hãy chuyển sang ngừng hoạt động`,
    details: { orderCount, healthRecordCount },
  });
}
