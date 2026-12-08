import { visionRequestCount } from './ocr-usage.service';

describe('visionRequestCount', () => {
  it('PDF: chỉ đếm trang được OCR, bỏ trang có lớp text', () => {
    const count = visionRequestCount({
      pages: [
        { index: 0, method: 'text' },
        { index: 1, method: 'ocr' },
        { index: 2, method: 'ocr' },
      ],
      images: [],
    });
    expect(count).toBe(2);
  });

  it('ảnh tải lên: đếm danh sách ảnh', () => {
    expect(visionRequestCount({ pages: null, images: [{ index: 0 }, { index: 1 }] })).toBe(2);
  });

  it('PDF toàn trang text hoặc DOCX: 0 request Vision', () => {
    expect(visionRequestCount({ pages: [{ index: 0, method: 'text' }], images: [] })).toBe(0);
    expect(visionRequestCount({ pages: null, images: [] })).toBe(0);
  });
});
