import { WalletService } from './wallet.service';

function build(live: number | null, ledger: number, inFlight = 0) {
  const prisma: any = { appConfig: { findUnique: jest.fn().mockResolvedValue(null) }, batchItemPayout: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: inFlight } }) } };
  const monnify: any = { getWalletBalance: jest.fn().mockResolvedValue({ available: live, reason: null }) };
  const svc = new WalletService(prisma, {} as any, monnify, {} as any, {} as any);
  (svc as any).computeBalance = jest.fn().mockResolvedValue({ balance: ledger, readyToSend: ledger });
  return { svc, monnify };
}

describe('getDisplayBalance (ready to send)', () => {
  it('is capped by the payout wallet; the rest is awaiting', async () => {
    const r = await build(11_180.04, 509_139.79).svc.getDisplayBalance('w');
    expect(r).toMatchObject({ balance: 509_139.79, readyToSend: 11_180.04, awaitingWallet: 497_959.75 });
  });

  it('is the ledger figure when the wallet holds more', async () => {
    expect(await build(900_000, 500_000).svc.getDisplayBalance('w')).toMatchObject({ readyToSend: 500_000, awaitingWallet: 0 });
  });

  it('sets aside money in flight', async () => {
    expect(await build(300_000, 500_000, 250_000).svc.getDisplayBalance('w')).toMatchObject({ readyToSend: 50_000 });
  });

  it('falls back to the ledger when the wallet cannot be read', async () => {
    expect(await build(null, 500_000).svc.getDisplayBalance('w')).toMatchObject({ readyToSend: 500_000, awaitingWallet: 0 });
  });

  it('reuses the wallet reading briefly', async () => {
    const { svc, monnify } = build(1, 2);
    await svc.getDisplayBalance('a');
    await svc.getDisplayBalance('b');
    expect(monnify.getWalletBalance).toHaveBeenCalledTimes(1);
  });
});

describe('getDisplayBalance on Nuvion', () => {
  it('is the Nuvion wallet alone, setting aside only Nuvion money in flight', async () => {
    const aggregate = jest.fn().mockResolvedValue({ _sum: { amount: 1_000 } });
    const prisma: any = { appConfig: { findUnique: jest.fn().mockResolvedValue({ value: 'nuvion' }) }, batchItemPayout: { aggregate } };
    const monnify: any = { getWalletBalance: jest.fn() };
    const nuvion: any = { getWalletBalance: jest.fn().mockResolvedValue({ available: 4_900, reason: null }) };
    const svc = new WalletService(prisma, {} as any, monnify, {} as any, nuvion);
    (svc as any).computeBalance = jest.fn().mockResolvedValue({ balance: 16_464, readyToSend: 16_464 });
    expect(await svc.getDisplayBalance('w')).toMatchObject({ payoutProvider: 'nuvion', providerBalance: 4_900, readyToSend: 3_900, awaitingWallet: 0, clearing: 0 });
    expect(aggregate.mock.calls[0][0].where.provider).toBe('nuvion');
    expect(monnify.getWalletBalance).not.toHaveBeenCalled();
  });

  it('can exceed the in-app balance, and an unreadable wallet sends nothing', async () => {
    const run = (available: number | null) => {
      const prisma: any = {
        appConfig: { findUnique: jest.fn().mockResolvedValue({ value: 'nuvion' }) },
        batchItemPayout: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }) },
      };
      const nuvion: any = { getWalletBalance: jest.fn().mockResolvedValue({ available, reason: null }) };
      const svc = new WalletService(prisma, {} as any, {} as any, {} as any, nuvion);
      (svc as any).computeBalance = jest.fn().mockResolvedValue({ balance: 100, readyToSend: 100 });
      return svc.getDisplayBalance('w');
    };
    await expect(run(500_000)).resolves.toMatchObject({ readyToSend: 500_000, balance: 100 });
    await expect(run(null)).resolves.toMatchObject({ readyToSend: 0, providerBalance: null });
  });
});

describe('setPayoutProvider', () => {
  function build(open: number, configured = true, others: any[] = [], connections: any[] = []) {
    const upsert = jest.fn();
    const tx: any = {
      $queryRaw: jest.fn(),
      appConfig: { findUnique: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue(others), upsert },
      batchItemPayout: { count: jest.fn().mockResolvedValue(open) },
      nuvionConnection: { findMany: jest.fn().mockResolvedValue(connections) },
    };
    const prisma: any = { $transaction: (fn: any) => fn(tx) };
    const svc = new WalletService(prisma, { recordTx: jest.fn() } as any, {} as any, {} as any, { configured: async () => configured, sharedAccountId: async () => 'shared' } as any);
    (svc as any).getPayoutWallets = jest.fn();
    return { svc, upsert };
  }

  it('switches when nothing is awaiting confirmation', async () => {
    const { svc, upsert } = build(0);
    await svc.setPayoutProvider('w', { id: 'u' } as any, 'nuvion');
    expect(upsert.mock.calls[0][0].create).toMatchObject({ key: 'payment_provider', value: 'nuvion' });
  });

  it('refuses while a payment is awaiting confirmation', async () => {
    const { svc, upsert } = build(2);
    await expect(svc.setPayoutProvider('w', { id: 'u' } as any, 'nuvion')).rejects.toThrow('awaiting confirmation');
    expect(upsert).not.toHaveBeenCalled();
  });

  it('refuses a second company on Nuvion', async () => {
    const { svc, upsert } = build(0, true, [{ value: 'nuvion', workspaceId: 'df', workspace: { name: 'DF Studios' } }]);
    await expect(svc.setPayoutProvider('w', { id: 'u' } as any, 'nuvion')).rejects.toThrow('DF Studios');
    expect(upsert).not.toHaveBeenCalled();
  });

  it('lets a company with its own key join one on the server key', async () => {
    const df = [{ value: 'nuvion', workspaceId: 'df', workspace: { name: 'DF Studios' } }];
    const { svc, upsert } = build(0, true, df, [{ workspaceId: 'w', accountId: 'mine', workspace: { name: 'Us' } }]);
    await svc.setPayoutProvider('w', { id: 'u' } as any, 'nuvion');
    expect(upsert).toHaveBeenCalled();
  });

  it("refuses the server key when its account is another company's own", async () => {
    const { svc } = build(0, true, [], [{ workspaceId: 'df', accountId: 'shared', workspace: { name: 'DF Studios' } }]);
    await expect(svc.setPayoutProvider('w', { id: 'u' } as any, 'nuvion')).rejects.toThrow('DF Studios');
  });

  it('refuses Nuvion when there is no key', async () => {
    await expect(build(0, false).svc.setPayoutProvider('w', { id: 'u' } as any, 'nuvion')).rejects.toThrow('Add a Nuvion API key');
  });
});
