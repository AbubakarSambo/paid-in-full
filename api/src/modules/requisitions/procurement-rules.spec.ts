import {
  approvableRoles,
  approvalProgress,
  canApprove,
  canSignReceipt,
  cleanAssignment,
  parseThreshold,
  receiptBlocksSubmission,
  receiptReminderDue,
  receiptStage,
  requiredApprovalCount,
  secondSignatureApproverId,
} from './procurement-rules';

const A = (userId: string, approvalRole: string, isBackup = false) => ({ userId, approvalRole, isBackup });
const ap = (approverUserId: string, approvalRole: string, approvalRound = 1, at = 0) => ({ approverUserId, approvalRole, approvalRound, createdAt: new Date(1_700_000_000_000 + at) });

describe('thresholds', () => {
  it('needs both approvals at any amount', () => {
    expect(requiredApprovalCount(500_000)).toBe(2);
    expect(requiredApprovalCount(500_000.01)).toBe(2);
    expect(requiredApprovalCount(5_000_000, 50)).toBe(2);
  });
  it('parses the workspace setting, falling back to ₦500,000', () => {
    expect(parseThreshold('750000')).toBe(750_000);
    expect(parseThreshold('₦1,200,000')).toBe(1_200_000);
    expect(parseThreshold('')).toBe(500_000);
    expect(parseThreshold(null)).toBe(500_000);
    expect(parseThreshold('abc')).toBe(500_000);
  });
});

describe('approval progress', () => {
  it('counts one decision per responsibility and per person, in the current round only', () => {
    const rows = [ap('u1', 'accountant'), ap('u1', 'procurement_head', 1, 1), ap('u2', 'accountant', 1, 2), ap('u3', 'general_manager', 0, 3)];
    const p = approvalProgress(100, 500_000, 1, rows);
    expect(p.count).toBe(1); // u1's second role and u2's duplicate role are ignored; round 0 is ignored
    expect(p.complete).toBe(false);
  });
  it('is complete at both roles by different people, at any amount; General Manager rows are ignored', () => {
    const rows = [ap('u1', 'accountant'), ap('u2', 'procurement_head', 1, 1)];
    expect(approvalProgress(100_000, 500_000, 1, rows).complete).toBe(true);
    expect(approvalProgress(600_000, 500_000, 1, rows).complete).toBe(true);
    expect(approvalProgress(100_000, 500_000, 1, [ap('u1', 'accountant'), ap('u3', 'general_manager', 1, 2)]).complete).toBe(false);
  });
  it('a new round starts from zero', () => {
    expect(approvalProgress(100, 500_000, 2, [ap('u1', 'accountant'), ap('u2', 'procurement_head')]).count).toBe(0);
  });
});

describe('who may approve', () => {
  const team = [A('acc', 'accountant'), A('head', 'procurement_head'), A('bk', 'accountant', true)];

  it('never the requester', () => {
    expect(canApprove(team, 'acc', 'accountant', 'acc')).toEqual({ ok: false, reason: 'The requester cannot approve their own requisition' });
  });
  it('only people assigned that responsibility', () => {
    expect(canApprove(team, 'req', 'accountant', 'head').ok).toBe(false);
    expect(canApprove(team, 'req', 'accountant', 'acc')).toEqual({ ok: true, asBackup: false });
  });
  it('a backup approves only when the requester holds the same responsibility', () => {
    expect(canApprove(team, 'req', 'accountant', 'bk').ok).toBe(false);
    expect(canApprove(team, 'acc', 'accountant', 'bk')).toEqual({ ok: true, asBackup: true });
  });
  it('lists the roles a person can act on right now', () => {
    expect(approvableRoles(team, 'req', 'acc')).toEqual(['accountant']);
    expect(approvableRoles(team, 'req', 'bk')).toEqual([]);
    expect(approvableRoles(team, 'acc', 'bk')).toEqual(['accountant']);
  });
});

describe('assignment validation', () => {
  it('rejects unknown roles and backups without the matching role', () => {
    expect('error' in cleanAssignment(['cfo'], [])).toBe(true);
    expect('error' in cleanAssignment(['general_manager'], [])).toBe(true);
    expect('error' in cleanAssignment(['accountant'], ['procurement_head'])).toBe(true);
    expect(cleanAssignment(['accountant', 'accountant'], ['accountant'])).toEqual({ roles: ['accountant'], backups: ['accountant'] });
  });
});

describe('goods receipts', () => {
  const day = 86_400_000;
  const paid = (daysAgo: number, now: Date) => new Date(now.getTime() - daysAgo * day);
  const now = new Date('2026-12-10T12:00:00Z');

  it('stages: requester, then second, then received', () => {
    expect(receiptStage(null)).toBe('awaiting_requester');
    expect(receiptStage({ firstById: 'a', secondById: null })).toBe('awaiting_second');
    expect(receiptStage({ firstById: 'a', secondById: 'b' })).toBe('received');
  });

  it('requester (or admin) signs first, a different person second', () => {
    const base = { status: 'QUEUED', requesterId: 'r', actorIsAdmin: false };
    expect(canSignReceipt({ ...base, receipt: null, actorId: 'x' }).ok).toBe(false);
    expect(canSignReceipt({ ...base, receipt: null, actorId: 'r' })).toEqual({ ok: true, step: 1 });
    expect(canSignReceipt({ ...base, receipt: null, actorId: 'x', actorIsAdmin: true })).toEqual({ ok: true, step: 1 });
    expect(canSignReceipt({ ...base, receipt: { firstById: 'r', secondById: null }, actorId: 'r' }).ok).toBe(false);
    expect(canSignReceipt({ ...base, receipt: { firstById: 'r', secondById: null }, actorId: 'y' })).toEqual({ ok: true, step: 2 });
    expect(canSignReceipt({ ...base, receipt: { firstById: 'r', secondById: 'y' }, actorId: 'z' }).ok).toBe(false);
    expect(canSignReceipt({ ...base, status: 'SUBMITTED', receipt: null, actorId: 'r' }).ok).toBe(false);
  });

  it('blocks a new request only for unsigned receipts older than 7 days and paid after the rollout', () => {
    expect(receiptBlocksSubmission(paid(8, now), null, now)).toBe(true);
    expect(receiptBlocksSubmission(paid(6, now), null, now)).toBe(false);
    expect(receiptBlocksSubmission(paid(8, now), { firstById: 'a', secondById: 'b' }, now)).toBe(false);
    expect(receiptBlocksSubmission(new Date('2026-10-01T00:00:00Z'), null, now)).toBe(false); // historical, exempt
    expect(receiptBlocksSubmission(null, null, now)).toBe(false);
  });

  it('reminders: after 24h, then every 48h, daily once overdue, never for finished or pre-rollout receipts', () => {
    const start = (d: number) => new Date(now.getTime() - d * day);
    const r = (stageStartedAt: Date, receipt = null as any, paidAt = start(1)) => receiptReminderDue({ receipt, stageStartedAt, paidAt, now });
    expect(r(start(0.5))).toBe(false);
    expect(r(start(1))).toBe(true);
    expect(r(start(2))).toBe(false);
    expect(r(start(3))).toBe(true);
    expect(r(start(9), null, start(8))).toBe(true); // overdue: daily
    expect(r(start(1), { firstById: 'a', secondById: 'b' })).toBe(false);
    expect(receiptReminderDue({ receipt: null, stageStartedAt: new Date('2026-11-01T00:00:00Z'), paidAt: new Date('2026-11-01T00:00:00Z'), now })).toBe(false);
  });

  it('second-signature reminder goes to a primary approver other than the first signer, else a backup', () => {
    const list = [{ userId: 'p', isBackup: false }, { userId: 'b', isBackup: true }];
    expect(secondSignatureApproverId(list, 'x')).toBe('p');
    expect(secondSignatureApproverId(list, 'p')).toBe('b');
    expect(secondSignatureApproverId([{ userId: 'p', isBackup: false }], 'p')).toBeNull();
  });
});
