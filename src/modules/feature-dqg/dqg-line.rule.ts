import { baseUnitNationalCode, dqgMappingProblem } from 'src/modules/feature-catalog/dqg-mapping/dqg-mapping.rule';

/** Lý do một dòng chứng từ KHÔNG được gửi lên CSDL Dược (7 lý do của `DqgPayloadBuilder`). */
export type DqgLineReason =
  'NOT_DRUG' | 'NOT_DQG' | 'NO_LOT' | 'CODE_TOO_LONG' | 'NO_PACKAGING' | 'MISSING_UNIT_CODE' | 'UNIT_NOT_IN_PACKAGING';

/** Câu giải thích ngắn (hiện ở cột "Gửi CSDL" của chi tiết phiếu). */
export const DQG_LINE_REASON_TEXT: Record<DqgLineReason, string> = {
  NOT_DRUG: 'Hàng hoá, không phải thuốc',
  NOT_DQG: 'Thuốc tự thêm, không có trong danh mục CSDL Dược',
  NO_LOT: 'Chưa quản lý theo lô (CSDL Dược bắt buộc có số lô)',
  CODE_TOO_LONG: 'Mã thuốc dài quá 20 ký tự',
  NO_PACKAGING: 'CSDL Dược chưa có quy cách đóng gói của thuốc — chưa gửi được, chờ CSDL bổ sung',
  MISSING_UNIT_CODE: 'Đơn vị cơ bản chưa ghép mã đơn vị quốc gia',
  UNIT_NOT_IN_PACKAGING: 'Đơn vị cơ bản không thuộc quy cách đóng gói của thuốc',
};

/** Số lô của hàng không theo lô (tồn đầu không lô). */
export const NO_LOT_BATCH_NUMBER = 'KHONG-LO';
/** Độ dài tối đa mã thuốc CSDL Dược chấp nhận. */
export const DQG_MAX_DRUG_CODE_LENGTH = 20;

export interface DqgLineInput {
  productType: string;
  trackBatches: boolean;
  batchNumber: string;
  drug: { code: string; source: string; packagings: readonly { nationalUnitCode: string }[] } | null;
  units: readonly { isBaseUnit: boolean; nationalUnitCode: string | null; unit: { nationalUnitCode: string | null } }[];
}

export type DqgLineCheck = { reason: DqgLineReason; unitId: string | null } | { reason: null; unitId: string };

/**
 * Luật DUY NHẤT quyết định một dòng có được gửi CSDL Dược hay không (builder và chi tiết phiếu sổ kho cùng dùng).
 * Thứ tự kiểm tra: loại hàng trước (hàng hoá không phải thuốc thì chuyện lô không còn ý nghĩa), rồi thuốc tự thêm,
 * lô, độ dài mã, rồi ghép đơn vị (thuốc không có quy cách → `NO_PACKAGING`, bất kể đơn vị) (`dqgMappingProblem`). Không có DB, không có hiệu ứng phụ.
 */
export function checkDqgLine(input: DqgLineInput): DqgLineCheck {
  const { drug } = input;
  if (input.productType !== 'DRUG' || !drug) return { reason: 'NOT_DRUG', unitId: null };
  if (drug.source !== 'DQG') return { reason: 'NOT_DQG', unitId: null };
  if (!input.trackBatches || input.batchNumber === NO_LOT_BATCH_NUMBER) return { reason: 'NO_LOT', unitId: null };
  if (drug.code.length > DQG_MAX_DRUG_CODE_LENGTH) return { reason: 'CODE_TOO_LONG', unitId: null };
  const unitId = baseUnitNationalCode(input.units);
  const problem = dqgMappingProblem({
    source: drug.source,
    baseUnitCode: unitId,
    packagingCodes: drug.packagings.map((packaging) => packaging.nationalUnitCode),
  });
  if (problem === 'NO_PACKAGING') return { reason: 'NO_PACKAGING', unitId: null };
  if (problem === 'MISSING_UNIT_CODE' || !unitId) return { reason: 'MISSING_UNIT_CODE', unitId: null };
  if (problem === 'UNIT_NOT_IN_PACKAGING') return { reason: 'UNIT_NOT_IN_PACKAGING', unitId };
  return { reason: null, unitId };
}
