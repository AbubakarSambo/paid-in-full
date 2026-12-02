import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../platform/audit-log.service';
import { EmailService } from '../email/email.service';
import { AUDIT_ACTIONS, CurrentUserData, isAdmin } from '../../common';
import { DbClient } from '../queue/queue-core';
import {
  APPROVAL_ROLE_LABEL,
  ApprovalRole,
  Assignment,
  RECEIPT_BLOCK_ROLLOUT_AT,
  APPROVAL_ROLES,
  RECEIPT_OVERDUE_DAYS,
  approvableRoles,
  approvalProgress,
  canApprove,
  canSignReceipt,
  cleanAssignment,
  isApprovalRole,
  isReceiptOverdue,
  parseThreshold,
  receiptBlocksSubmission,
  receiptReminderDue,
  receiptStage,
  secondSignatureApproverId,
} from './procurement-rules';

const num = (d: Prisma.Decimal | number | null | undefined) => (d == null ? 0 : Number(d));
const nameOf = (u: { displayName: string | null; firstName: string; lastName: string; email: string }) =>
  u.displayName || `${u.firstName} ${u.lastName}`.trim() || u.email;

export interface SignReceiptInput {
  kind?: 'goods' | 'work';
  receivedQty?: number | null;
  condition?: 'complete' | 'partial' | 'issues';
  notes?: string | null;
}

/**
 * "Standard procurement" mode (workspace config `procurement_mode = standard`): role-based approvals before a
 * request is cleared and queued, backup approvers, and a two-signature goods/work receipt after payment.
 * Simple mode is untouched; every method here is a no-op for it where that makes sense.
 */
@Injectable()
export class ProcurementService {
  private readonly logger = new Logger(ProcurementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly email: EmailService,
  ) {}

  // ─── configuration ─────────────────────────────────────────────────────

  async config(workspaceId: string, client: DbClient = this.prisma) {
    const rows = await client.appConfig.findMany({
      where: { workspaceId, key: { in: ['procurement_mode', 'proc_second_approval_above'] } },
    });
    const get = (k: string) => rows.find((r) => r.key === k)?.value;
    return {
      standard: String(get('procurement_mode') ?? '').toLowerCase() === 'standard',
      threshold: parseThreshold(get('proc_second_approval_above')),
    };
  }

  async isStandard(workspaceId: string, client: DbClient = this.prisma) {
    return (await this.config(workspaceId, client)).standard;
  }

  /** Approvers see every request awaiting a decision, whatever their ordinary role. */
  async isAssignedApprover(workspaceId: string, userId: string) {
    return (await this.prisma.procurementApprover.count({ where: { workspaceId, userId, approvalRole: { in: [...APPROVAL_ROLES] } } })) > 0;
  }

  private assignments(workspaceId: string, client: DbClient = this.prisma): Promise<Assignment[]> {
    return client.procurementApprover.findMany({ where: { workspaceId, approvalRole: { in: [...APPROVAL_ROLES] } } }).then((rows) =>
      rows.map((r) => ({ userId: r.userId, approvalRole: r.approvalRole, isBackup: r.isBackup })),
    );
  }

  // ─── approvers (admin) ─────────────────────────────────────────────────

  /** Settings screen + approval panel: mode, threshold, the team's responsibilities, and mine. */
  async overview(user: CurrentUserData) {
    const { workspaceId } = user;
    const [cfg, rows] = await Promise.all([
      this.config(workspaceId),
      this.prisma.procurementApprover.findMany({
        where: { workspaceId, approvalRole: { in: [...APPROVAL_ROLES] } },
        include: { user: { select: { id: true, email: true, firstName: true, lastName: true, displayName: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const people = new Map<string, { userId: string; name: string; email: string; roles: Array<{ role: string; isBackup: boolean }> }>();
    for (const r of rows) {
      const p = people.get(r.userId) ?? { userId: r.userId, name: nameOf(r.user), email: r.user.email, roles: [] };
      p.roles.push({ role: r.approvalRole, isBackup: r.isBackup });
      people.set(r.userId, p);
    }
    const coverage = ([...APPROVAL_ROLES] as ApprovalRole[]).map((role) => ({
      role,
      label: APPROVAL_ROLE_LABEL[role],
      primaries: rows.filter((r) => r.approvalRole === role && !r.isBackup).length,
      backups: rows.filter((r) => r.approvalRole === role && r.isBackup).length,
    }));
    return {
      mode: cfg.standard ? 'standard' : 'simple',
      threshold: cfg.threshold,
      approvers: [...people.values()],
      coverage,
      myRoles: rows.filter((r) => r.userId === user.id).map((r) => ({ role: r.approvalRole, isBackup: r.isBackup })),
    };
  }

  /** Replace one member's responsibilities (and which of them are backup). Admin only. */
  async setApprover(user: CurrentUserData, targetUserId: string, roles: unknown, backupRoles: unknown) {
    const { workspaceId } = user;
    if (!isAdmin(user)) throw new ForbiddenException('Only an admin can change approval responsibilities');
    const cleaned = cleanAssignment(roles, backupRoles);
    if ('error' in cleaned) throw new BadRequestException(cleaned.error);
    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
      select: { isActive: true },
    });
    if (!member?.isActive) throw new BadRequestException('This person is not a member of the workspace');

    await this.prisma.$transaction(async (tx) => {
      await tx.procurementApprover.deleteMany({ where: { workspaceId, userId: targetUserId } });
      if (cleaned.roles.length) {
        await tx.procurementApprover.createMany({
          data: cleaned.roles.map((role) => ({
            workspaceId,
            userId: targetUserId,
            approvalRole: role,
            isBackup: cleaned.backups.includes(role),
            createdById: user.id,
          })),
        });
      }
      await this.audit.recordTx(tx, workspaceId, user, AUDIT_ACTIONS.PROCUREMENT_APPROVER_SET, targetUserId, {
        roles: cleaned.roles,
        backups: cleaned.backups,
      }, { type: 'user', id: targetUserId });
    });
    return { userId: targetUserId, roles: cleaned.roles, backups: cleaned.backups };
  }

  // ─── approvals ─────────────────────────────────────────────────────────

  /**
   * Approval state for a set of requisitions, shaped for the list and detail screens. `viewer` decides which
   * responsibilities they can act on right now.
   */
  async approvalState(
    workspaceId: string,
    reqs: Array<{ id: string; requestedById: string; status: string; total: Prisma.Decimal | number; approvalRound: number }>,
    viewerId: string,
  ) {
    if (!reqs.length) return new Map<string, unknown>();
    const cfg = await this.config(workspaceId);
    if (!cfg.standard) return new Map<string, unknown>();
    const [rows, assignments] = await Promise.all([
      this.prisma.requisitionApproval.findMany({
        where: { workspaceId, requisitionId: { in: reqs.map((r) => r.id) } },
        include: { approver: { select: { id: true, firstName: true, lastName: true, displayName: true, email: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      this.assignments(workspaceId),
    ]);
    const out = new Map<string, unknown>();
    for (const r of reqs) {
      const mine = rows.filter((a) => a.requisitionId === r.id);
      const progress = approvalProgress(num(r.total), cfg.threshold, r.approvalRound, mine);
      const open = r.status === 'SUBMITTED' || r.status === 'PROCUREMENT_CLEARED';
      out.set(r.id, {
        round: r.approvalRound,
        count: progress.count,
        required: progress.required,
        complete: progress.complete,
        approvals: progress.accepted.map((a) => {
          const full = mine.find((m) => m.approverUserId === a.approverUserId && m.approvalRole === a.approvalRole && m.approvalRound === a.approvalRound)!;
          return { role: a.approvalRole, label: isApprovalRole(a.approvalRole) ? APPROVAL_ROLE_LABEL[a.approvalRole] : a.approvalRole, userId: a.approverUserId, name: nameOf(full.approver), at: a.createdAt };
        }),
        missingRoles: ([...APPROVAL_ROLES] as ApprovalRole[]).filter((role) => !progress.roles.has(role)),
        canApproveAs: open && !progress.complete ? approvableRoles(assignments, r.requestedById, viewerId).filter((role) => !progress.roles.has(role)) : [],
      });
    }
    return out;
  }

  /** Record one responsibility's approval. Clears the request automatically once complete. */
  async approve(user: CurrentUserData, requisitionId: string, role: string) {
    const { workspaceId } = user;
    if (!isApprovalRole(role)) throw new BadRequestException('Unknown procurement approval role');
    if (!(await this.isStandard(workspaceId))) throw new ConflictException('Standard procurement is not enabled');

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM requisitions WHERE id = ${requisitionId} AND workspace_id = ${workspaceId} FOR UPDATE`;
      const r = await tx.requisition.findFirst({ where: { id: requisitionId, workspaceId } });
      if (!r) throw new NotFoundException('Requisition not found');
      if (r.status !== 'SUBMITTED' && r.status !== 'PROCUREMENT_CLEARED') throw new ConflictException('This requisition is not open for approval');

      const cfg = await this.config(workspaceId, tx);
      const assignments = await this.assignments(workspaceId, tx);
      const check = canApprove(assignments, r.requestedById, role, user.id);
      if (!check.ok) throw new ForbiddenException(check.reason);

      const before = approvalProgress(num(r.total), cfg.threshold, r.approvalRound, await tx.requisitionApproval.findMany({ where: { requisitionId: r.id } }));
      if (before.complete) throw new ConflictException('This item already has all required approvals');

      try {
        await tx.requisitionApproval.create({
          data: { workspaceId, requisitionId: r.id, approvalRound: r.approvalRound, approverUserId: user.id, approvalRole: role },
        });
      } catch (e) {
        if ((e as { code?: string }).code === 'P2002') throw new ConflictException('This responsibility or person has already approved this item');
        throw e;
      }

      const after = approvalProgress(num(r.total), cfg.threshold, r.approvalRound, await tx.requisitionApproval.findMany({ where: { requisitionId: r.id } }));
      if (after.complete && r.status === 'SUBMITTED') {
        await tx.requisition.update({ where: { id: r.id }, data: { status: 'PROCUREMENT_CLEARED', clearedAt: new Date(), clearedById: user.id } });
      }
      await this.audit.recordTx(tx, workspaceId, user, AUDIT_ACTIONS.REQUISITION_ITEM_APPROVED, r.reqRef ?? r.description, {
        requisitionId: r.id,
        approvalRole: role,
        approvalRound: r.approvalRound,
        approvalCount: after.count,
        requiredCount: after.required,
        total: num(r.total),
        backupApproval: check.asBackup,
        routedForRequester: check.asBackup ? r.requestedById : null,
      }, { type: 'requisition', id: r.id });
      return { approved: true, role, count: after.count, required: after.required, complete: after.complete, backupApproval: check.asBackup };
    });
    return result;
  }

  /** Throws unless this requisition has every approval its amount requires (standard mode only). */
  async assertApprovalComplete(workspaceId: string, req: { id: string; total: Prisma.Decimal | number; approvalRound: number }, client: DbClient = this.prisma) {
    const cfg = await this.config(workspaceId, client);
    if (!cfg.standard) return;
    const rows = await client.requisitionApproval.findMany({ where: { requisitionId: req.id } });
    if (!approvalProgress(num(req.total), cfg.threshold, req.approvalRound, rows).complete) {
      throw new ConflictException('This item needs its required responsibility approvals first');
    }
  }

  // ─── receipts ──────────────────────────────────────────────────────────

  /** Earliest payment time per requisition, from its paid queue lines. */
  private async paidAtByRequisition(requisitionIds: string[]) {
    const out = new Map<string, Date>();
    if (!requisitionIds.length) return out;
    const items = await this.prisma.batchItem.findMany({
      where: { requisitionId: { in: requisitionIds }, paidAt: { not: null } },
      select: { requisitionId: true, paidAt: true },
    });
    for (const i of items) {
      if (!i.requisitionId || !i.paidAt) continue;
      const cur = out.get(i.requisitionId);
      if (!cur || i.paidAt < cur) out.set(i.requisitionId, i.paidAt);
    }
    return out;
  }

  /** Blocks a requester with overdue (older than 7 days, unsigned) receipts from raising new requests. */
  async assertNoOverdueReceipts(workspaceId: string, requesterId: string) {
    if (!(await this.isStandard(workspaceId))) return;
    const queued = await this.prisma.requisition.findMany({
      where: { workspaceId, requestedById: requesterId, status: 'QUEUED' },
      select: { id: true, goodsReceipt: { select: { firstById: true, secondById: true } } },
    });
    if (!queued.length) return;
    const paid = await this.paidAtByRequisition(queued.map((q) => q.id));
    const overdue = queued.filter((q) => receiptBlocksSubmission(paid.get(q.id), q.goodsReceipt)).length;
    if (overdue > 0) {
      throw new ConflictException(
        `You have ${overdue} receipt note(s) overdue. Confirm what you received under Requisitions > Receipts before raising a new request.`,
      );
    }
  }

  /** Requisitions that reached the queue, with their payment date and signature progress. */
  async listReceipts(user: CurrentUserData, opts: { filter?: 'pending' | 'overdue' | 'received' | 'all'; mine?: boolean; limit?: number } = {}) {
    const { workspaceId } = user;
    const filter = opts.filter ?? 'pending';
    const restricted = opts.mine || (user.role === 'REQUESTER' && !(await this.isAssignedApprover(workspaceId, user.id)));
    const reqs = await this.prisma.requisition.findMany({
      where: { workspaceId, status: 'QUEUED', ...(restricted ? { requestedById: user.id } : {}) },
      orderBy: { queuedAt: 'desc' },
      take: 10_000,
      include: { goodsReceipt: true, requestedBy: { select: { firstName: true, lastName: true, displayName: true, email: true } } },
    });
    const paid = await this.paidAtByRequisition(reqs.map((r) => r.id));
    const people = new Set<string>();
    for (const r of reqs) for (const id of [r.goodsReceipt?.firstById, r.goodsReceipt?.secondById]) if (id) people.add(id);
    const users = people.size
      ? await this.prisma.user.findMany({ where: { id: { in: [...people] } }, select: { id: true, firstName: true, lastName: true, displayName: true, email: true } })
      : [];
    const names = new Map(users.map((u) => [u.id, nameOf(u)]));

    const all = reqs.map((r) => {
      const g = r.goodsReceipt;
      const paidAt = paid.get(r.id) ?? null;
      return {
        requisitionId: r.id,
        reqRef: r.reqRef,
        description: r.description,
        vendorName: r.vendorName,
        total: num(r.total),
        requesterId: r.requestedById,
        requesterName: nameOf(r.requestedBy),
        paidAt,
        stage: receiptStage(g),
        overdue: isReceiptOverdue(paidAt, g),
        receipt: g && {
          kind: g.kind,
          receivedQty: g.receivedQty == null ? null : num(g.receivedQty),
          condition: g.condition,
          notes: g.notes,
          firstBy: g.firstById ? { id: g.firstById, name: names.get(g.firstById) ?? 'Someone', at: g.firstAt } : null,
          secondBy: g.secondById ? { id: g.secondById, name: names.get(g.secondById) ?? 'Someone', at: g.secondAt } : null,
        },
      };
    });
    // Payments before the rollout are listed but never counted in the navigation badge.
    const recent = all.filter((r) => r.paidAt && r.paidAt >= RECEIPT_BLOCK_ROLLOUT_AT);
    const counts = {
      recentOutstanding: recent.filter((r) => r.stage !== 'received').length,
      recentOverdue: recent.filter((r) => r.overdue).length,
      outstanding: all.filter((r) => r.stage !== 'received').length,
      overdue: all.filter((r) => r.overdue).length,
      received: all.filter((r) => r.stage === 'received').length,
      all: all.length,
    };
    const items = all.filter((r) =>
      filter === 'all' ? true : filter === 'received' ? r.stage === 'received' : filter === 'overdue' ? r.overdue : r.stage !== 'received',
    );
    const limit = Math.min(Math.max(opts.limit ?? 300, 1), 1000);
    return { items: items.slice(0, limit), counts, truncated: items.length > limit, overdueAfterDays: RECEIPT_OVERDUE_DAYS };
  }

  /** Navigation badge: how many receipts still need signatures, and how many are overdue. */
  async pendingSummary(user: CurrentUserData) {
    if (!(await this.isStandard(user.workspaceId))) return { outstandingCount: 0, overdueCount: 0 };
    const r = await this.listReceipts(user, { filter: 'pending' });
    return { outstandingCount: r.counts.recentOutstanding, overdueCount: r.counts.recentOverdue };
  }

  async signReceipt(user: CurrentUserData, requisitionId: string, input: SignReceiptInput) {
    const { workspaceId } = user;
    const req = await this.prisma.requisition.findFirst({
      where: { id: requisitionId, workspaceId },
      include: { goodsReceipt: true },
    });
    if (!req) throw new NotFoundException('Requisition not found');
    const check = canSignReceipt({
      status: req.status,
      receipt: req.goodsReceipt,
      actorId: user.id,
      requesterId: req.requestedById,
      actorIsAdmin: isAdmin(user),
    });
    if (!check.ok) throw new ConflictException(check.reason);
    const notes = input.notes?.trim() || null;

    const step = await this.prisma.$transaction(async (tx) => {
      if (check.step === 1) {
        await tx.goodsReceipt.create({
          data: {
            workspaceId,
            requisitionId: req.id,
            kind: input.kind ?? 'goods',
            receivedQty: input.receivedQty ?? null,
            condition: input.condition ?? 'complete',
            notes,
            firstById: user.id,
            firstAt: new Date(),
          },
        });
      } else {
        const g = req.goodsReceipt!;
        const res = await tx.goodsReceipt.updateMany({
          where: { id: g.id, secondById: null },
          data: { secondById: user.id, secondAt: new Date(), ...(notes ? { notes } : {}) },
        });
        if (res.count !== 1) throw new ConflictException('This receipt is already fully signed');
      }
      await this.audit.recordTx(tx, workspaceId, user, AUDIT_ACTIONS.RECEIPT_SIGNED, req.reqRef ?? req.description, {
        requisitionId: req.id,
        step: check.step,
      }, { type: 'requisition', id: req.id });
      return check.step;
    });
    return { step };
  }

  // ─── reminders ─────────────────────────────────────────────────────────

  /** Daily at 08:00 Lagos (07:00 UTC): remind whoever has to sign a goods/work receipt next. */
  @Cron('0 7 * * *')
  async sendReceiptReminders() {
    // Off unless explicitly enabled: staging holds copies of real users and must never email them.
    if (process.env.PROCUREMENT_REMINDERS_ENABLED !== 'true') return;
    try {
      const workspaces = await this.prisma.appConfig.findMany({ where: { key: 'procurement_mode' }, select: { workspaceId: true, value: true } });
      let sent = 0;
      for (const w of workspaces) {
        if (String(w.value).toLowerCase() !== 'standard') continue;
        sent += await this.remindWorkspace(w.workspaceId);
      }
      if (sent) this.logger.log(`Receipt reminders sent: ${sent}`);
    } catch (error) {
      this.logger.error(`Receipt reminders failed: ${(error as Error).message}`);
    }
  }

  async remindWorkspace(workspaceId: string, now = new Date()): Promise<number> {
    const [reqs, approvers, ws] = await Promise.all([
      this.prisma.requisition.findMany({
        where: { workspaceId, status: 'QUEUED', OR: [{ goodsReceipt: null }, { goodsReceipt: { secondById: null } }] },
        include: { goodsReceipt: true, requestedBy: { select: { id: true, email: true, firstName: true, displayName: true, isActive: true } } },
        take: 1000,
      }),
      this.prisma.procurementApprover.findMany({ where: { workspaceId, approvalRole: 'procurement_head' } }),
      this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } }),
    ]);
    const paid = await this.paidAtByRequisition(reqs.map((r) => r.id));
    let sent = 0;
    for (const r of reqs) {
      const g = r.goodsReceipt;
      const paidAt = paid.get(r.id);
      // The clock for the current step: payment time while awaiting the requester, the first signature after that.
      const stageStartedAt = g?.firstById ? g.firstAt : paidAt;
      if (!receiptReminderDue({ receipt: g, stageStartedAt, paidAt, now })) continue;

      let to: { email: string; name?: string } | null = null;
      if (!g?.firstById) {
        if (r.requestedBy.isActive) to = { email: r.requestedBy.email, name: r.requestedBy.displayName || r.requestedBy.firstName };
      } else {
        const approverId = secondSignatureApproverId(approvers.map((a) => ({ userId: a.userId, isBackup: a.isBackup })), g.firstById);
        const u = approverId ? await this.prisma.user.findUnique({ where: { id: approverId }, select: { email: true, firstName: true, displayName: true, isActive: true } }) : null;
        if (u?.isActive) to = { email: u.email, name: u.displayName || u.firstName };
      }
      if (!to) continue;
      const step = g?.firstById ? 'second signature' : 'your signature';
      try {
        await this.email.send(to.email, 'NOTIFICATION', {
          title: `Receipt needs ${step}`,
          body: `${r.vendorName ?? 'A vendor'} was paid ₦${num(r.total).toLocaleString('en-NG')} for "${r.description}". Please confirm what was received under Requisitions > Receipts${isReceiptOverdue(paidAt, g, now) ? ' (overdue: new requests are blocked until this is signed)' : ''}.`,
          recipientName: to.name,
          workspaceName: ws?.name,
          url: '/app?tab=requisitions',
          ctaText: 'Open receipts',
        });
        sent++;
      } catch (error) {
        this.logger.warn(`Receipt reminder for ${r.id} failed: ${(error as Error).message}`);
      }
    }
    return sent;
  }
}

export { RECEIPT_BLOCK_ROLLOUT_AT };
