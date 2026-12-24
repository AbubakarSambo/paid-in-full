import { SubscriptionStatus, WorkspaceStatus } from '@prisma/client';

/** Spec §5.10 #17: "Paused if not paid within 7 days of due." */
export const PIF_GRACE_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

/** Keeps the legacy subscriptionStatus (read by SubscriptionReadOnlyGuard) in step with the console status. */
export function subscriptionStatusFor(status: WorkspaceStatus): SubscriptionStatus {
  switch (status) {
    case WorkspaceStatus.ACTIVE:
      return SubscriptionStatus.ACTIVE;
    case WorkspaceStatus.LEAD:
    case WorkspaceStatus.TRIAL:
      return SubscriptionStatus.TRIALING;
    case WorkspaceStatus.DEAD:
      return SubscriptionStatus.CANCELLED;
    default: // PAUSED, SUSPENDED → read-only
      return SubscriptionStatus.EXPIRED;
  }
}

export interface PifDueFields {
  status: WorkspaceStatus;
  paidUntil: Date | null;
  nextDueDate: Date | null;
  trialEndDate: Date | null;
  billingDay?: number | null;
}

/**
 * Next due date = explicit nextDueDate, else paidUntil (the paid period ends), else trial end.
 * Overdue once past due and not paid through it; should pause once 7 days past due.
 */
export function pifDueInfo(ws: PifDueFields, now = new Date()) {
  const nextDue = ws.nextDueDate ?? ws.paidUntil ?? ws.trialEndDate ?? null;
  const paidThrough = ws.paidUntil && nextDue ? ws.paidUntil >= nextDue && ws.paidUntil > now : false;
  const overdue = !!nextDue && nextDue < now && !paidThrough;
  const graceEndsAt = nextDue ? new Date(nextDue.getTime() + PIF_GRACE_DAYS * DAY) : null;
  const shouldPause = overdue && !!graceEndsAt && graceEndsAt < now && (ws.status === WorkspaceStatus.ACTIVE || ws.status === WorkspaceStatus.TRIAL);
  return { nextDue, overdue, graceEndsAt, shouldPause, daysOverdue: overdue && nextDue ? Math.floor((now.getTime() - nextDue.getTime()) / DAY) : 0 };
}

export interface AccessFields {
  status: WorkspaceStatus;
  subscriptionStatus: SubscriptionStatus;
  isGrandfathered: boolean;
  paidUntil: Date | null;
  nextDueDate: Date | null;
  trialEndDate: Date | null;
  billingDay?: number | null;
}

/** The one definition of "read-only": used by SubscriptionReadOnlyGuard and by the in-app banner. */
export function isSubscriptionExpired(
  ws: { subscriptionStatus: string; trialEndDate: Date | null; isGrandfathered: boolean },
  now = new Date(),
): boolean {
  if (ws.isGrandfathered) return false;
  return ws.subscriptionStatus === 'EXPIRED' || (ws.subscriptionStatus === 'TRIALING' && !!ws.trialEndDate && now > ws.trialEndDate);
}

/** Days before an end date at which admins are warned (and the banner appears). */
export const EXPIRY_WARNING_DAYS = 7;
export const EXPIRY_NOTICE_STEPS = [7, 3, 1];

export type AccessState = 'ok' | 'trial_ending' | 'renewal_due' | 'overdue_grace' | 'read_only';

export interface AccessInfo {
  state: AccessState;
  readOnly: boolean;
  /** The date that matters for this state: trial end, due date, or the day it goes read-only. */
  endsAt: Date | null;
  /** Whole UTC calendar days from today to endsAt (0 = today, negative = passed). */
  daysLeft: number | null;
}

const utcDay = (d: Date) => Math.floor(d.getTime() / DAY);

/** What the workspace should be told: read-only now, or an end date coming up within a week. */
export function subscriptionAccess(ws: AccessFields, now = new Date()): AccessInfo {
  const daysTo = (d: Date | null) => (d ? utcDay(d) - utcDay(now) : null);
  if (ws.isGrandfathered) return { state: 'ok', readOnly: false, endsAt: null, daysLeft: null };

  const due = pifDueInfo(ws, now);
  if (isSubscriptionExpired(ws, now)) {
    const endsAt = ws.subscriptionStatus === 'TRIALING' ? ws.trialEndDate : due.nextDue;
    return { state: 'read_only', readOnly: true, endsAt, daysLeft: daysTo(endsAt) };
  }
  if (ws.subscriptionStatus === 'CANCELLED') return { state: 'ok', readOnly: false, endsAt: null, daysLeft: null };

  const onTrial = ws.subscriptionStatus === 'TRIALING' || ws.status === WorkspaceStatus.TRIAL || ws.status === WorkspaceStatus.LEAD;
  if (onTrial && !ws.paidUntil) {
    const left = daysTo(ws.trialEndDate);
    if (left !== null && left <= EXPIRY_WARNING_DAYS) return { state: 'trial_ending', readOnly: false, endsAt: ws.trialEndDate, daysLeft: left };
    return { state: 'ok', readOnly: false, endsAt: null, daysLeft: null };
  }
  if (due.overdue) {
    // Still working, but pauses (read-only) once the grace period ends.
    return { state: 'overdue_grace', readOnly: false, endsAt: due.graceEndsAt, daysLeft: daysTo(due.graceEndsAt) };
  }
  const left = daysTo(due.nextDue);
  if (left !== null && left <= EXPIRY_WARNING_DAYS) return { state: 'renewal_due', readOnly: false, endsAt: due.nextDue, daysLeft: left };
  return { state: 'ok', readOnly: false, endsAt: null, daysLeft: null };
}

/** The notice step ({7,3,1}) a workspace is in for `daysLeft`: the smallest step at or above it. */
export function noticeStep(daysLeft: number): number | null {
  if (daysLeft > EXPIRY_WARNING_DAYS) return null;
  return EXPIRY_NOTICE_STEPS.filter((t) => daysLeft <= t).sort((a, b) => a - b)[0] ?? 1;
}

export function addPeriod(from: Date, period: '30d' | '90d' | '1y'): Date {
  const d = new Date(from);
  if (period === '1y') d.setFullYear(d.getFullYear() + 1);
  else d.setDate(d.getDate() + (period === '30d' ? 30 : 90));
  return d;
}

export interface PifCoverageInput {
  amount: number;
  /** Plan terms; null when the workspace has no plan row. */
  plan: { monthly: number; setupFee: number; prepayMonths: number; prepayMonthly: number } | null;
  setupFeePaid: boolean;
  /** Used when there is no plan (the workspace's own monthly amount, else the amount itself). */
  fallbackMonthly: number;
  /** The price agreed with this client; it wins over the plan's list price. */
  agreedMonthly?: number | null;
}

/**
 * How many months a subscription payment buys, ported from Lovable's billing-collection rules:
 * a payment first covers an unpaid setup fee (when it is large enough), the remainder buys the prepay
 * bundle if it reaches `prepayMonthly * prepayMonths`, otherwise whole months at the client's agreed price
 * (else the plan's). Less than one month's price buys nothing: it is recorded but extends nothing.
 */
export function pifPaymentCoverage(i: PifCoverageInput) {
  const monthly = i.agreedMonthly || (i.plan ? i.plan.monthly : i.fallbackMonthly);
  let remaining = i.amount;
  let coversSetup = false;
  if (i.plan && i.plan.setupFee > 0 && !i.setupFeePaid && i.amount >= i.plan.setupFee) {
    coversSetup = true;
    remaining = i.amount - i.plan.setupFee;
  }
  let months = 1;
  if (i.plan && i.plan.prepayMonths > 0 && i.plan.prepayMonthly > 0 && remaining >= i.plan.prepayMonthly * i.plan.prepayMonths) {
    months = i.plan.prepayMonths;
  } else if (monthly > 0) {
    months = Math.floor(remaining / monthly);
  }
  return { months, coversSetup };
}

/** What a card payment charges for one month: the agreed price, else the plan's. Null = not payable online. */
export function pifMonthlyPrice(agreed: number | null, planMonthly: number | null): number | null {
  const price = agreed || planMonthly || 0;
  return price > 0 ? price : null;
}

/** Automatic renewal runs from the day before the due date until the workspace would be paused. */
export function isCardRenewalDue(ws: PifDueFields, now = new Date()): boolean {
  if (ws.status !== WorkspaceStatus.ACTIVE && ws.status !== WorkspaceStatus.TRIAL) return false;
  const { nextDue } = pifDueInfo(ws, now);
  if (!nextDue) return false;
  const soon = new Date(now.getTime() + DAY);
  if (ws.paidUntil && ws.paidUntil > soon) return false;
  return nextDue <= soon && now.getTime() - nextDue.getTime() <= PIF_GRACE_DAYS * DAY;
}
