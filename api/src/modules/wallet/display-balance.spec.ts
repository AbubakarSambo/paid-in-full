import { WalletService } from './wallet.service';

function build(live: number | null, ledger: number, inFlight = 0) {
  const prisma: any = { batchItemPayout: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: inFlight } }) } };
  const monnify: any = { getWalletBalance: jest.fn().mockResolvedValue({ available: live, reason: null }) };
  const svc = new WalletService(prisma, {} as any, monnify, {} as any);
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
