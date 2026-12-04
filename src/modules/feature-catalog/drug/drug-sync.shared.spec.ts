import { MAX_WARNINGS, WarningSink } from './drug-sync.shared';

function makeDb() {
  const createMany = jest.fn().mockResolvedValue({ count: 0 });
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const tx = { drugSyncRunWarning: { createMany }, drugSyncRun: { updateMany } };
  const $transaction = jest.fn((fn: (t: typeof tx) => Promise<void>) => fn(tx));
  return { createMany, updateMany, tx, db: { $transaction } };
}

describe('WarningSink', () => {
  it('ghi đủ mọi cảnh báo theo lô, cột Json chỉ giữ MAX_WARNINGS dòng đầu + dòng đếm', async () => {
    const { createMany, updateMany, db } = makeDb();
    const sink = new WarningSink();
    const total = MAX_WARNINGS + 2500;
    for (let i = 0; i < total; i++) sink.add(`w${i}`);

    const json = sink.toArray();
    expect(json).toHaveLength(MAX_WARNINGS + 1);
    expect(json.at(-1)).toBe('… và 2500 cảnh báo khác');

    await sink.flush(db as never, 'r1');
    const calls = createMany.mock.calls as [{ data: unknown[] }][];
    expect(calls.reduce((n, [arg]) => n + arg.data.length, 0)).toBe(total);
    expect(calls.length).toBeGreaterThan(1);
    expect(updateMany).toHaveBeenCalledWith({ where: { id: 'r1' }, data: { warningCount: { increment: total } } });

    await sink.flush(db as never, 'r1');
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it('flush lỗi: giữ lại để ghi lại, không ghi trùng vì cả lô nằm trong một transaction', async () => {
    const { createMany, db } = makeDb();
    // Transaction thật rollback khi lỗi: mô phỏng bằng cách không tính lần gọi lỗi.
    db.$transaction.mockImplementationOnce(() => Promise.reject(new Error('db')));
    const sink = new WarningSink();
    sink.add('a');
    await expect(sink.flush(db as never, 'r1')).rejects.toThrow('db');
    await sink.flush(db as never, 'r1');
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenLastCalledWith({ data: [{ runId: 'r1', message: 'a' }] });
  });

  it('writeInTx chưa đổi bộ nhớ: transaction rollback thì không để lại cảnh báo; commit sau khi xong mới tính', async () => {
    const { createMany, tx } = makeDb();
    const sink = new WarningSink();
    await sink.writeInTx(tx as never, 'r1', ['x', 'y']);
    expect(createMany).toHaveBeenCalledTimes(1);
    // Giả lập rollback: không gọi commit.
    expect(sink.toArray()).toEqual([]);
    sink.commit(['x', 'y']);
    expect(sink.toArray()).toEqual(['x', 'y']);
    // commit không đẩy vào hàng chờ ghi
    const { db, createMany: cm2 } = makeDb();
    await sink.flush(db as never, 'r1');
    expect(cm2).not.toHaveBeenCalled();
  });

  it('tiếp tục sau tạm dừng: không ghi lại cảnh báo cũ, dòng đếm tính theo tổng đã biết', async () => {
    const sink = new WarningSink(['x', '… và 5 cảnh báo khác'], 10);
    sink.add('y');
    expect(sink.toArray().at(-1)).toBe('… và 9 cảnh báo khác');
    const { db, createMany } = makeDb();
    await sink.flush(db as never, 'r1');
    expect(createMany).toHaveBeenCalledWith({ data: [{ runId: 'r1', message: 'y' }] });
  });
});
