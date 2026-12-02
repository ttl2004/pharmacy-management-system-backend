/**
 * Tên thiết bị dễ đọc từ User-Agent cho danh sách phiên, ví dụ "Chrome · Windows", "Safari · iOS". Chỉ nhận diện
 * các trình duyệt/hệ điều hành phổ biến — đủ để người dùng nhận ra máy của mình, không cần thư viện ngoài.
 * Thứ tự kiểm tra quan trọng: Edge/Opera/Cốc Cốc/Samsung đều mang chuỗi "Chrome", Chrome lại mang chuỗi "Safari".
 */
const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/coc_coc_browser/i, 'Cốc Cốc'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\/|Chromium\//, 'Chrome'],
  [/Version\/[\d.]+.*Safari\//, 'Safari'],
  [/PostmanRuntime\//, 'Postman'],
  [/^curl\//, 'curl'],
  [/okhttp\//i, 'Ứng dụng Android'],
  [/^Dart\//, 'Ứng dụng di động'],
];

const SYSTEMS: [RegExp, string][] = [
  [/Windows/, 'Windows'],
  [/Android/, 'Android'],
  [/iPhone|iPad|iPod/, 'iOS'],
  [/CrOS/, 'ChromeOS'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/Linux/, 'Linux'],
];

const UNKNOWN_DEVICE = 'Thiết bị không xác định';

export function describeUserAgent(userAgent: string | null | undefined): string {
  if (!userAgent) return UNKNOWN_DEVICE;
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const parts = [browser, system].filter((part): part is string => !!part);
  return parts.length ? parts.join(' · ') : UNKNOWN_DEVICE;
}
