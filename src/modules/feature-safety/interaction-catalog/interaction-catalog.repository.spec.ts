import { escapeLike } from 'src/common/utils/like-pattern.util';

describe('tìm kiếm danh mục: escape', () => {
  it('thoát %, _ và \\ để từ khoá luôn là chữ thường', () => {
    expect(escapeLike('50%_x\\')).toBe('50\\%\\_x\\\\');
  });
});
