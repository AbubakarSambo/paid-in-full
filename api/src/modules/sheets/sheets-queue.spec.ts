import { SheetsService } from './sheets.service';

function make() {
  const svc = new SheetsService({} as any, { get: jest.fn() } as any, {} as any);
  const pushBatches = jest.fn().mockResolvedValue({ ok: true, status: 'SYNCED', rows: 1, updated: 0, appended: 1 });
  (svc as any).pushBatches = pushBatches;
  return { svc, pushBatches };
}

describe('SheetsService batch sync queue', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('merges a burst of events for one workspace into a single sync', async () => {
    const { svc, pushBatches } = make();
    ['a', 'b', 'c', 'a'].forEach((id) => svc.queueBatchSync('w1', id));
    expect(pushBatches).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(5_100);
    expect(pushBatches).toHaveBeenCalledTimes(1);
    expect(pushBatches.mock.calls[0][1]).toEqual({ id: { in: ['a', 'b', 'c'] } });
  });

  it('keeps workspaces separate', async () => {
    const { svc, pushBatches } = make();
    svc.queueBatchSync('w1', 'a');
    svc.queueBatchSync('w2', 'b');
    await jest.advanceTimersByTimeAsync(5_100);
    expect(pushBatches).toHaveBeenCalledTimes(2);
  });

  it('syncBatches pushes in chunks of 8 and sums the rows', async () => {
    const { svc, pushBatches } = make();
    const res = await svc.syncBatches('w1', Array.from({ length: 20 }, (_, i) => `b${i}`));
    expect(pushBatches).toHaveBeenCalledTimes(3);
    expect(res).toMatchObject({ ok: true, status: 'SYNCED', rows: 3 });
  });

  it('stops at the first failing chunk so earlier chunks stay synced', async () => {
    const { svc, pushBatches } = make();
    pushBatches.mockResolvedValueOnce({ ok: true, status: 'SYNCED', rows: 1 }).mockRejectedValueOnce(new Error('timeout'));
    (svc as any).fail = jest.fn().mockResolvedValue({ ok: false, status: 'ERROR', message: 'timeout' });
    const res = await svc.syncBatches('w1', Array.from({ length: 20 }, (_, i) => `b${i}`));
    expect(pushBatches).toHaveBeenCalledTimes(2);
    expect(res.status).toBe('ERROR');
  });
});
