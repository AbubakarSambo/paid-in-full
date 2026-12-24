import { isCardRenewalDue, isSubscriptionExpired, noticeStep, pifMonthlyPrice, pifPaymentCoverage, subscriptionAccess } from './pif-billing';

const managed = { monthly: 60_000, setupFee: 0, prepayMonths: 6, prepayMonthly: 55_000 };
const standalone = { monthly: 0, setupFee: 1_200_000, prepayMonths: 12, prepayMonthly: 0 };

describe('pifPaymentCoverage (Lovable billing-collection rules)', () => {
  it('buys whole months at the plan price; less than a month buys nothing', () => {
    expect(pifPaymentCoverage({ amount: 180_000, plan: managed, setupFeePaid: false, fallbackMonthly: 1 })).toEqual({ months: 3, coversSetup: false });
    expect(pifPaymentCoverage({ amount: 10_000, plan: managed, setupFeePaid: false, fallbackMonthly: 1 }).months).toBe(0);
  });

  it("uses the client's agreed price over the plan's list price", () => {
    expect(pifPaymentCoverage({ amount: 45_000, plan: managed, setupFeePaid: false, fallbackMonthly: 1, agreedMonthly: 45_000 }).months).toBe(1);
    expect(pifPaymentCoverage({ amount: 1_967.75, plan: null, setupFeePaid: false, fallbackMonthly: 45_000 }).months).toBe(0);
  });

  it('buys the prepay bundle when the amount reaches prepayMonthly x prepayMonths (a discount over 6 x 60k)', () => {
    expect(pifPaymentCoverage({ amount: 330_000, plan: managed, setupFeePaid: false, fallbackMonthly: 1 }).months).toBe(6);
    expect(pifPaymentCoverage({ amount: 329_999, plan: managed, setupFeePaid: false, fallbackMonthly: 1 }).months).toBe(5);
  });

  it('a large-enough payment first covers an unpaid setup fee, and only the remainder buys months', () => {
    const plan = { ...managed, setupFee: 100_000 };
    expect(pifPaymentCoverage({ amount: 160_000, plan, setupFeePaid: false, fallbackMonthly: 1 })).toEqual({ months: 1, coversSetup: true });
    expect(pifPaymentCoverage({ amount: 160_000, plan, setupFeePaid: true, fallbackMonthly: 1 })).toEqual({ months: 2, coversSetup: false });
    expect(pifPaymentCoverage({ amount: 90_000, plan, setupFeePaid: false, fallbackMonthly: 1 }).coversSetup).toBe(false); // too small
  });

  it('a setup-fee-only plan (no monthly price) credits one month after the fee', () => {
    expect(pifPaymentCoverage({ amount: 1_200_000, plan: standalone, setupFeePaid: false, fallbackMonthly: 1 })).toEqual({ months: 1, coversSetup: true });
  });

  it('without a plan row, falls back to the workspace amount', () => {
    expect(pifPaymentCoverage({ amount: 120_000, plan: null, setupFeePaid: false, fallbackMonthly: 60_000 }).months).toBe(2);
  });
});

describe('subscription access (banner, notices and the read-only guard share one rule)', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  const day = (n: number) => new Date(now.getTime() + n * 86_400_000);
  const ws = (p: Record<string, unknown>) =>
    ({ status: 'ACTIVE', subscriptionStatus: 'ACTIVE', isGrandfathered: false, paidUntil: day(30), nextDueDate: day(30), trialEndDate: null, ...p }) as any;

  it('treats an ended trial and EXPIRED as read-only, and grandfathered as never', () => {
    expect(isSubscriptionExpired({ subscriptionStatus: 'TRIALING', trialEndDate: day(-1), isGrandfathered: false }, now)).toBe(true);
    expect(isSubscriptionExpired({ subscriptionStatus: 'EXPIRED', trialEndDate: null, isGrandfathered: false }, now)).toBe(true);
    expect(isSubscriptionExpired({ subscriptionStatus: 'EXPIRED', trialEndDate: null, isGrandfathered: true }, now)).toBe(false);
    expect(isSubscriptionExpired({ subscriptionStatus: 'ACTIVE', trialEndDate: day(-9), isGrandfathered: false }, now)).toBe(false);
  });

  it('is quiet for a workspace paid well ahead', () => {
    expect(subscriptionAccess(ws({}), now).state).toBe('ok');
  });

  it('warns during the last week of a trial, then reports read-only once it ends', () => {
    const trial = { status: 'TRIAL', subscriptionStatus: 'TRIALING', paidUntil: null, nextDueDate: null };
    expect(subscriptionAccess(ws({ ...trial, trialEndDate: day(10) }), now).state).toBe('ok');
    expect(subscriptionAccess(ws({ ...trial, trialEndDate: day(5) }), now)).toMatchObject({ state: 'trial_ending', readOnly: false, daysLeft: 5 });
    expect(subscriptionAccess(ws({ ...trial, trialEndDate: day(-1) }), now)).toMatchObject({ state: 'read_only', readOnly: true });
  });

  it('warns before a paid period ends, then goes into the overdue grace, then read-only when paused', () => {
    expect(subscriptionAccess(ws({ paidUntil: day(4), nextDueDate: day(4) }), now)).toMatchObject({ state: 'renewal_due', daysLeft: 4 });
    expect(subscriptionAccess(ws({ paidUntil: day(-2), nextDueDate: day(-2) }), now)).toMatchObject({ state: 'overdue_grace', readOnly: false, daysLeft: 5 });
    expect(subscriptionAccess(ws({ status: 'PAUSED', subscriptionStatus: 'EXPIRED', paidUntil: day(-9), nextDueDate: day(-9) }), now).state).toBe('read_only');
  });

  it('shows nothing for a grandfathered workspace', () => {
    expect(subscriptionAccess(ws({ isGrandfathered: true, paidUntil: null, nextDueDate: null, subscriptionStatus: 'EXPIRED' }), now).state).toBe('ok');
  });

  it('steps notices down 7 → 3 → 1', () => {
    expect([8, 7, 5, 3, 2, 1, 0].map(noticeStep)).toEqual([null, 7, 7, 3, 3, 1, 1]);
  });
});

describe('card renewal', () => {
  const now = new Date('2026-12-15T05:00:00Z');
  const day = (n: number) => new Date(now.getTime() + n * 86_400_000);
  const ws = (due: number, p: Record<string, unknown> = {}) =>
    ({ status: 'ACTIVE', paidUntil: day(due), nextDueDate: day(due), trialEndDate: null, ...p }) as any;

  it('charges from the day before the due date to the end of the grace period, and not outside it', () => {
    expect([2, 1, 0, -3, -7, -8].map((d) => isCardRenewalDue(ws(d), now))).toEqual([false, true, true, true, true, false]);
  });

  it('never charges a paused or dead client, or one already paid ahead', () => {
    expect(isCardRenewalDue(ws(0, { status: 'PAUSED' }), now)).toBe(false);
    expect(isCardRenewalDue(ws(0, { status: 'DEAD' }), now)).toBe(false);
    expect(isCardRenewalDue(ws(0, { paidUntil: day(30) }), now)).toBe(false);
  });

  it('prices a month from the agreed amount, then the plan, else not payable', () => {
    expect(pifMonthlyPrice(45_000, 60_000)).toBe(45_000);
    expect(pifMonthlyPrice(null, 49_000)).toBe(49_000);
    expect(pifMonthlyPrice(null, 0)).toBeNull();
  });
});
