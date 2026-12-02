/** Giới hạn độ dài bệnh sử (khớp schema và migration của task 2.1). */
export const HEALTH_FOR_WHOM_MAX = 50;
export const HEALTH_CONTENT_MAX = 4000;
export const HEALTH_REASON_MAX = 300;

/** Nhãn "Mua cho" mặc định, luôn đứng đầu danh sách gợi ý. */
export const DEFAULT_FOR_WHOM = 'Bản thân';

/** Cách khách được xem bệnh sử: ghi vào nhật ký (`metadata.via`). */
export type HealthViewVia = 'BRANCH' | 'COUNTER_LOOKUP' | 'CHAIN';
