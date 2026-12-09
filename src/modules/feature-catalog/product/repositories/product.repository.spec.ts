import { ProductRepository } from './product.repository';

describe('ProductRepository.findUnitsSold', () => {
  it('chỉ đọc dòng đơn hàng, không xét bảng giá', async () => {
    const priceBookItem = { findMany: jest.fn() };
    const orderItem = { findMany: jest.fn().mockResolvedValue([{ productUnitId: 'pu-2' }]) };
    const repository = new ProductRepository({} as never);

    const result = await repository.findUnitsSold({ priceBookItem, orderItem } as never, ['pu-1', 'pu-2']);

    expect(priceBookItem.findMany).not.toHaveBeenCalled();
    expect(result).toEqual(new Set(['pu-2']));
  });
});
