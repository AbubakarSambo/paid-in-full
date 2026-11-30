import { payoutWalletCover } from './payout-math';

describe('payoutWalletCover (shared payout wallet pre-check)', () => {
  it('refuses a run far larger than the wallet', () => {
    expect(payoutWalletCover(335_000, 5, 11_180.04, 0)).toEqual({ covered: false, sendable: 10_930.04, needed: 335_250 });
  });

  it('keeps room for transfer charges', () => {
    expect(payoutWalletCover(100_000, 1, 100_000, 0).covered).toBe(false);
    expect(payoutWalletCover(100_000, 1, 100_050, 0).covered).toBe(true);
  });

  it('subtracts money already in flight for other runs', () => {
    expect(payoutWalletCover(100_000, 1, 300_000, 250_000).covered).toBe(false);
  });

  it('never reports a negative sendable amount, and an empty run is always covered', () => {
    expect(payoutWalletCover(0, 0, 0, 500)).toEqual({ covered: true, sendable: 0, needed: 0 });
  });
});
