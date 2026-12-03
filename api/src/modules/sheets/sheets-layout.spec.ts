import { BATCH_COL, BATCH_HEADER, batchRow, BatchLineForSheet, dateSerial, isPaidForSheet } from './sheets-layout';

const line = (over: Partial<BatchLineForSheet> = {}) =>
  ({
    id: 'line-1',
    date: new Date('2026-11-07T00:00:00Z'),
    vendorName: 'YEMERE FROZEN FOODS',
    description: 'Crab – 07/11/2026',
    coaTag: 'Kitchen COS',
    units: 10,
    unitName: 'Kg',
    unitAmount: 10000,
    total: 100000,
    pnlPeriod: '2026-11',
    payoutStatus: 'SUCCESS',
    payCategoryName: 'COS',
    createdById: null,
    approvedById: null,
    paidById: null,
    paidAt: new Date('2026-11-28T10:00:00Z'),
    payouts: [],
    costCenter: { name: 'Living Room', code: null },
    location: null,
    ...over,
  }) as unknown as BatchLineForSheet;

describe('sheets layout (Lovable 18-column order)', () => {
  it('has one cell per header column, in the old order', () => {
    const row = batchRow({ batchRef: 'COS BATCH 261112', payCategoryName: 'COS' }, line(), { postedBy: 'Peace Morgan', approvedBy: 'Owuno' });
    expect(row).toHaveLength(BATCH_HEADER.length);
    expect(BATCH_HEADER.slice(0, 6)).toEqual(['Batch Ref', 'Date', 'Pay Category', 'Vendor', 'Description', 'COA']);
    expect(row[BATCH_COL.vendor]).toBe('YEMERE FROZEN FOODS');
    expect(row[BATCH_COL.description]).toBe('Crab – 07/11/2026');
    expect(row[BATCH_COL.gross]).toBe(100000);
    expect(row[BATCH_COL.status]).toBe('Approved');
    expect(row[BATCH_COL.pnlPeriod]).toBe('2026-11-01');
    expect(row[BATCH_COL.paymentDate]).toBe('2026-11-28');
    expect(row[BATCH_COL.paymentMonth]).toBe('2026-11-01');
    expect(row[BATCH_COL.bu]).toBe('Living Room');
    expect(row[BATCH_COL.postedBy]).toBe('Peace Morgan');
    expect(row[BATCH_COL.lineId]).toBe('line-1');
  });

  it('only paid, not-returned lines are sent', () => {
    expect(isPaidForSheet({ payoutStatus: 'SUCCESS' })).toBe(true);
    expect(isPaidForSheet({ payoutStatus: 'SUCCESS', returnedAt: new Date() })).toBe(false);
    expect(isPaidForSheet({ payoutStatus: 'PENDING' })).toBe(false);
    expect(isPaidForSheet({ payoutStatus: 'FAILED' })).toBe(false);
  });

  it('turns ISO dates into Google date serials', () => {
    expect(dateSerial('2026-11-27')).toBe(46353);
    expect(dateSerial('hello')).toBe('hello');
    expect(dateSerial(5)).toBe(5);
  });
});
