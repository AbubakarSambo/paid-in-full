/**
 * Standard-procurement rules (ported from the Lovable app's SQL functions and triggers). Pure functions,
 * no I/O, so every rule is unit-tested. The service layer enforces them on the real data.
 */
export const DEFAULT_SECOND_APPROVAL_ABOVE = 500_000;
export const RECEIPT_OVERDUE_DAYS = 7;
/** Receipts for payments made before this moment never block a requester (rollout of the receipt rule in Lovable). */
export const RECEIPT_BLOCK_ROLLOUT_AT = new Date('2026-11-20T16:00:00Z');
const DAY_MS = 86_400_000;

/** Two responsibilities, both must approve. (General Manager was retired Dec 2026; old rows are ignored.) */
export const APPROVAL_ROLES = ['accountant', 'procurement_head'] as const;
export type ApprovalRole = (typeof APPROVAL_ROLES)[number];

export const APPROVAL_ROLE_LABEL: Record<ApprovalRole, string> = {
  accountant: 'Accountant',
  procurement_head: 'Head of Procurement',
};

export function isApprovalRole(value: unknown): value is ApprovalRole {
  return typeof value === 'string' && (APPROVAL_ROLES as readonly string[]).includes(value);
}

/** workspace config `proc_second_approval_above` is stored as text such as "500000" or "₦500,000". */
export function parseThreshold(raw: unknown): number {
  if (raw == null || String(raw).trim() === '') return DEFAULT_SECOND_APPROVAL_ABOVE;
  const n = Number(String(raw).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_SECOND_APPROVAL_ABOVE;
}

/** Every request needs both responsibilities, whatever the amount (the old limit no longer applies). */
export function requiredApprovalCount(_total?: number | null, _threshold?: number): number {
  return APPROVAL_ROLES.length;
}

export interface ApprovalRow {
  approvalRound: number;
  approverUserId: string;
  approvalRole: string;
  createdAt: Date;
}

/**
 * Mirrors the database's two uniqueness rules (one decision per responsibility and one per person
 * within a round). Only approvals from the requisition's current round count.
 */
export function approvalProgress(total: number | null | undefined, threshold: number, round: number, approvals: ApprovalRow[]) {
  const roles = new Set<ApprovalRole>();
  const people = new Set<string>();
  const accepted: ApprovalRow[] = [];
  const ordered = approvals.filter((a) => a.approvalRound === round).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  for (const a of ordered) {
    if (!isApprovalRole(a.approvalRole)) continue;
    if (roles.has(a.approvalRole) || people.has(a.approverUserId)) continue;
    roles.add(a.approvalRole);
    people.add(a.approverUserId);
    accepted.push(a);
  }
  const required = requiredApprovalCount(total, threshold);
  return { accepted, roles, count: roles.size, required, complete: roles.size >= required };
}

export interface Assignment {
  userId: string;
  approvalRole: string;
  isBackup: boolean;
}

/** A backup steps in only when the requester holds the same responsibility. */
export function backupRouteNeeded(assignments: Assignment[], requesterId: string | null | undefined, role: ApprovalRole): boolean {
  if (!requesterId) return false;
  return assignments.some((a) => a.userId === requesterId && a.approvalRole === role);
}

export type ApproveCheck = { ok: true; asBackup: boolean } | { ok: false; reason: string };

/** Everything that must hold for `actorId` to record an approval as `role` on a requisition. */
export function canApprove(
  assignments: Assignment[],
  requesterId: string | null | undefined,
  role: ApprovalRole,
  actorId: string,
): ApproveCheck {
  if (actorId === requesterId) return { ok: false, reason: 'The requester cannot approve their own requisition' };
  const mine = assignments.find((a) => a.userId === actorId && a.approvalRole === role);
  if (!mine) return { ok: false, reason: 'You are not assigned this procurement approval role' };
  if (mine.isBackup && !backupRouteNeeded(assignments, requesterId, role)) {
    return { ok: false, reason: 'A backup can approve only when the requester holds this responsibility' };
  }
  return { ok: true, asBackup: mine.isBackup };
}

/** Roles `actorId` may approve as right now for this requester (for the UI). */
export function approvableRoles(assignments: Assignment[], requesterId: string | null | undefined, actorId: string): ApprovalRole[] {
  return APPROVAL_ROLES.filter((role) => canApprove(assignments, requesterId, role, actorId).ok);
}

/** Validate an approver-assignment request (admin screen). Returns cleaned lists or an error message. */
export function cleanAssignment(roles: unknown, backupRoles: unknown): { roles: ApprovalRole[]; backups: ApprovalRole[] } | { error: string } {
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const cleanRoles: ApprovalRole[] = [];
  for (const r of list(roles)) {
    if (!isApprovalRole(r)) return { error: `Unknown approval responsibility: ${String(r)}` };
    if (!cleanRoles.includes(r)) cleanRoles.push(r);
  }
  const backups: ApprovalRole[] = [];
  for (const r of list(backupRoles)) {
    if (!isApprovalRole(r) || !cleanRoles.includes(r)) return { error: 'A backup designation requires the matching approval responsibility' };
    if (!backups.includes(r)) backups.push(r);
  }
  return { roles: cleanRoles, backups };
}

// ─── goods receipts ──────────────────────────────────────────────────────

export type ReceiptLike = { firstById: string | null; secondById: string | null } | null | undefined;
export type ReceiptStage = 'awaiting_requester' | 'awaiting_second' | 'received';

export function receiptStage(g: ReceiptLike): ReceiptStage {
  if (!g || !g.firstById) return 'awaiting_requester';
  if (!g.secondById) return 'awaiting_second';
  return 'received';
}

export const isReceiptPending = (g: ReceiptLike) => receiptStage(g) !== 'received';

export function isReceiptOverdue(paidAt: Date | null | undefined, g: ReceiptLike, now = new Date()): boolean {
  if (!paidAt || !isReceiptPending(g)) return false;
  return now.getTime() - paidAt.getTime() > RECEIPT_OVERDUE_DAYS * DAY_MS;
}

/** A receipt blocks the requester from submitting a new request only for payments after the rollout. */
export function receiptBlocksSubmission(paidAt: Date | null | undefined, g: ReceiptLike, now = new Date()): boolean {
  return !!paidAt && paidAt >= RECEIPT_BLOCK_ROLLOUT_AT && isReceiptOverdue(paidAt, g, now);
}

export type SignCheck = { ok: true; step: 1 | 2 } | { ok: false; reason: string };

/** Requester (or an admin) signs first; a different member signs second. */
export function canSignReceipt(args: {
  status: string;
  receipt: ReceiptLike;
  actorId: string;
  requesterId: string;
  actorIsAdmin: boolean;
}): SignCheck {
  const { status, receipt, actorId, requesterId, actorIsAdmin } = args;
  if (status !== 'QUEUED') return { ok: false, reason: 'Only approved requests that reached the queue can be received' };
  if (!receipt || !receipt.firstById) {
    if (actorId !== requesterId && !actorIsAdmin) return { ok: false, reason: 'The requester signs the receipt first' };
    return { ok: true, step: 1 };
  }
  if (receipt.secondById) return { ok: false, reason: 'This receipt is already fully signed' };
  if (receipt.firstById === actorId) return { ok: false, reason: 'A second, different person must confirm this receipt' };
  return { ok: true, step: 2 };
}

/** Daily reminder check: first after 24h, then every 48h; overdue receipts remind daily. */
export function receiptReminderDue(args: { receipt: ReceiptLike; stageStartedAt: Date | null | undefined; paidAt: Date | null | undefined; now?: Date }): boolean {
  const { receipt, stageStartedAt, paidAt, now = new Date() } = args;
  if (!isReceiptPending(receipt) || !stageStartedAt) return false;
  if (stageStartedAt < RECEIPT_BLOCK_ROLLOUT_AT) return false;
  if (isReceiptOverdue(paidAt, receipt, now)) return true;
  const elapsedDays = Math.floor((now.getTime() - stageStartedAt.getTime()) / DAY_MS);
  return elapsedDays >= 1 && (elapsedDays - 1) % 2 === 0;
}

/** Who should be asked for the second signature: a primary Head of Procurement, else a backup, never the first signer. */
export function secondSignatureApproverId(approvers: Array<{ userId: string; isBackup: boolean }>, firstSigner: string | null | undefined): string | null {
  const primary = approvers.find((a) => !a.isBackup && a.userId !== firstSigner);
  if (primary) return primary.userId;
  return approvers.find((a) => a.isBackup && a.userId !== firstSigner)?.userId ?? null;
}
