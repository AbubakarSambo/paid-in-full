import { BatchesService } from './batches.service';

const line = (description: string) => ({ id: description, date: new Date(), vendorName: 'Musa Stores', description, bundleLabel: null, total: 100, paidAmount: 100, payoutStatus: 'SUCCESS' });
const batch = { id: 'b', batchRef: 'COS BATCH 2612001', payCategoryName: 'COS', payoutStatus: 'SUCCESS', items: [line('Beef 20kg'), line('Rice')] };

const service = () => {
  const findMany = jest.fn(async (_: any) => [batch]);
  const svc = Object.assign(Object.create(BatchesService.prototype), { prisma: { batch: { findMany } }, kpis: async () => ({}) }) as BatchesService;
  return { svc, findMany };
};

describe('batch search', () => {
  it('finds a payment by what was bought, across all batches, and returns the matching lines', async () => {
    const { svc, findMany } = service();
    const res = await svc.list('w', { search: 'beef' });
    expect(res.paidBatches[0].matchedLines.map((l) => l.description)).toEqual(['Beef 20kg']);
    expect(findMany.mock.calls[1][0].where.OR).toContainEqual({
      items: { some: { OR: expect.arrayContaining([{ description: { contains: 'beef', mode: 'insensitive' } }]) } },
    });
  });

  it('returns no matched lines without a search', async () => {
    const { svc, findMany } = service();
    const res = await svc.list('w', {});
    expect(res.paidBatches[0].matchedLines).toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});
