import { WalletService } from './wallet.service';

/** One payment is unconfirmed; the company currently uses `own`, or else the server key's account. */
function build(newAccount: string, own: string | null = null, shared: string | null = 'shared') {
  const upsert = jest.fn();
  const db: any = {
    $queryRaw: jest.fn(),
    nuvionConnection: {
      findUnique: jest.fn().mockResolvedValue(own && { accountId: own }),
      findMany: jest.fn().mockResolvedValue([]),
      upsert,
    },
    nuvionRecipient: { deleteMany: jest.fn() },
    appConfig: { findMany: jest.fn().mockResolvedValue([]) },
    batchItemPayout: { count: jest.fn().mockResolvedValue(1) },
  };
  db.$transaction = (fn: any) => fn(db);
  const nuvion: any = {
    mockMode: true,
    encrypt: (s: string) => s,
    verifyKey: async () => newAccount,
    sharedAccountId: async () => shared,
    deleteWebhook: jest.fn(),
    forget: jest.fn(),
  };
  const svc = new WalletService(db, { recordTx: jest.fn() } as any, {} as any, {} as any, nuvion);
  (svc as any).getPayoutWallets = jest.fn();
  const connect = () => svc.connectNuvion('w', { id: 'u' } as any, { apiKey: 'key-12345678' }, 'https://api.test');
  return { connect, upsert };
}

describe('saving a Nuvion key while a payment is unconfirmed', () => {
  it.each([
    ["the server key's account, for a company on the server key", 'shared', null],
    ["the company's own account", 'mine', 'mine'],
  ])('allows a key for %s', async (_name, next, own) => {
    const { connect, upsert } = build(next, own);
    await connect();
    expect(upsert).toHaveBeenCalled();
  });

  it.each([
    ['another account', 'other', null, 'shared'],
    ["the server account, when the company uses its own", 'shared', 'mine', 'shared'],
    ['an account that cannot be compared', 'other', null, null],
  ])('refuses %s', async (_name, next, own, shared) => {
    const { connect, upsert } = build(next, own, shared);
    await expect(connect()).rejects.toThrow('still unconfirmed');
    expect(upsert).not.toHaveBeenCalled();
  });
});
