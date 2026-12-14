import { DisbursementService } from './disbursement.service';

/** A line of ₦1,000 and a company with nothing on the in-app balance. */
function preview(provider: string, live: { available: number | null; reason: string | null }) {
  const item = { id: 'i', vendorName: 'V', total: 1000, whtRate: 0, vendorBankCode: '058', vendorAcctNo: '2222222222', payoutStatus: 'PENDING', payouts: [] };
  const prisma: any = {
    batch: { findFirst: jest.fn().mockResolvedValue({ batchRef: 'B', items: [item] }) },
    appConfig: { findUnique: jest.fn().mockResolvedValue({ value: provider }), findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
  };
  const wallet: any = {
    getBalance: async () => ({ readyToSend: 0, clearing: 0 }),
    payoutWalletBalance: async () => live,
    reservedInFlight: async () => 0,
  };
  const svc = new DisbursementService(prisma, {} as any, {} as any, wallet, {} as any, {} as any, {} as any, {} as any, {} as any);
  return svc.preview('w', 'b', { lines: [{ itemId: 'i' }] } as any);
}

describe("paying from a company's own Monnify wallet", () => {
  it('is limited by that wallet, not the in-app balance', async () => {
    await expect(preview('monnify_own', { available: 5000, reason: null })).resolves.toMatchObject({ canSubmit: true, shortBy: 0, errors: [] });
    await expect(preview('monnify_own', { available: 500, reason: null })).resolves.toMatchObject({ canSubmit: false });
  });

  it('is stopped when that wallet cannot be read', async () => {
    await expect(preview('monnify_own', { available: null, reason: 'down' })).resolves.toMatchObject({ canSubmit: false, readyToSend: 0 });
  });

  it('leaves the shared wallet limited by the in-app balance', async () => {
    await expect(preview('monnify', { available: 5000, reason: null })).resolves.toMatchObject({ canSubmit: false, shortBy: 1000 });
  });
});
