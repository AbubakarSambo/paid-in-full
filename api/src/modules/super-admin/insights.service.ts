import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const TZ = 'Africa/Lagos';
/** A payout leg still in flight after this long is "stuck" (the 1-minute recovery job should have settled it). */
const STUCK_MINUTES = 15;
const DORMANT_DAYS = 30;

const n = (v: unknown) => (v == null ? 0 : Number(v));
const pct = (cur: number, prev: number) => (prev === 0 ? (cur === 0 ? 0 : null) : Math.round(((cur - prev) / prev) * 1000) / 10);

/**
 * Platform-wide, read-only usage and health numbers for the SUPER_ADMIN console. Everything is an
 * aggregate over existing tables (no new storage). Day buckets use the Lagos calendar day.
 */
@Injectable()
export class InsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async insights(daysRaw?: number) {
    const days = Math.min(Math.max(Math.floor(daysRaw || 30), 1), 365);
    const now = new Date();
    const from = new Date(now.getTime() - days * 86_400_000);
    const prevFrom = new Date(from.getTime() - days * 86_400_000);

    const [cur, prev, series, hours, weekdays, byWorkspace, funnel, plans, health] = await Promise.all([
      this.period(from, now),
      this.period(prevFrom, from),
      this.dailySeries(from, now),
      this.hourly(from, now),
      this.weekdayUsage(from, now),
      this.workspaces(from, now),
      this.funnel(from, now),
      this.plans(),
      this.health(),
    ]);

    const headline = Object.fromEntries(
      (Object.keys(cur) as Array<keyof typeof cur>).map((k) => [k, { value: cur[k], previous: prev[k], changePct: pct(cur[k], prev[k]) }]),
    );

    return {
      range: { days, from: from.toISOString(), to: now.toISOString(), timezone: TZ },
      headline,
      series,
      hours,
      weekdays,
      workspaces: byWorkspace,
      funnel,
      plans,
      health,
      generatedAt: now.toISOString(),
    };
  }

  /**
   * Money-free usage for support staff (CLIENT_SETUP): who is using the platform, how often, and who
   * has gone quiet. Counts and dates only; no amounts, balances or volumes ever leave this method.
   */
  async usage(daysRaw?: number) {
    const days = Math.min(Math.max(Math.floor(daysRaw || 30), 1), 365);
    const now = new Date();
    const from = new Date(now.getTime() - days * 86_400_000);
    const [rows, weekdays] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          id: string; name: string; status: string; plan_tier: string; created_at: Date; members: bigint;
          active_users: bigint; active_days: bigint; pay_count: bigint; fail_count: bigint; last_activity: Date | null; last_payment: Date | null;
        }>
      >`
        SELECT w.id, w.name, w.status::text AS status, w.plan_tier::text AS plan_tier, w.created_at,
          (SELECT COUNT(*) FROM workspace_members m WHERE m.workspace_id = w.id AND m.is_active) AS members,
          COALESCE(au.users, 0) AS active_users, COALESCE(au.days, 0) AS active_days,
          COALESCE(p.pay_count, 0) AS pay_count, COALESCE(p.fail_count, 0) AS fail_count,
          (SELECT MAX(created_at) FROM audit_log a WHERE a.workspace_id = w.id) AS last_activity,
          (SELECT MAX(COALESCE(b.completed_at, b.created_at)) FROM batch_item_payouts b WHERE b.workspace_id = w.id AND b.status = 'SUCCESS' AND b.leg = 'VENDOR') AS last_payment
        FROM workspaces w
        LEFT JOIN LATERAL (
          SELECT COUNT(DISTINCT user_id) AS users, COUNT(DISTINCT (a.created_at AT TIME ZONE ${TZ})::date) AS days
          FROM audit_log a WHERE a.workspace_id = w.id AND a.user_id IS NOT NULL AND a.created_at >= ${from} AND a.created_at < ${now}
        ) au ON true
        LEFT JOIN LATERAL (
          SELECT COUNT(*) FILTER (WHERE status = 'SUCCESS' AND leg = 'VENDOR') AS pay_count,
                 COUNT(*) FILTER (WHERE status IN ('FAILED','REVERSED') AND leg = 'VENDOR') AS fail_count
          FROM batch_item_payouts b WHERE b.workspace_id = w.id AND COALESCE(b.completed_at, b.created_at) >= ${from} AND COALESCE(b.completed_at, b.created_at) < ${now}
        ) p ON true
        ORDER BY COALESCE(au.days, 0) DESC, w.name`,
      this.weekdayUsage(from, now),
    ]);
    const dayMs = 86_400_000;
    return {
      range: { days, from: from.toISOString(), to: now.toISOString(), timezone: TZ },
      weekdays: weekdays.map(({ day, payoutCount, actions, activeUsers }) => ({ day, payoutCount, actions, activeUsers })),
      workspaces: rows.map((r) => {
        const last = r.last_activity ?? null;
        return {
          id: r.id,
          name: r.name,
          status: r.status,
          planTier: r.plan_tier,
          createdAt: r.created_at,
          members: n(r.members),
          activeUsers: n(r.active_users),
          activeDays: n(r.active_days),
          paymentCount: n(r.pay_count),
          failedCount: n(r.fail_count),
          lastActivityAt: last,
          lastPaymentAt: r.last_payment,
          daysSinceActivity: last ? Math.floor((now.getTime() - new Date(last).getTime()) / dayMs) : null,
          daysSincePayment: r.last_payment ? Math.floor((now.getTime() - new Date(r.last_payment).getTime()) / dayMs) : null,
        };
      }),
      generatedAt: now.toISOString(),
    };
  }

  /** The headline numbers for one window. */
  private async period(from: Date, to: Date) {
    const [pay, top, ws, users, newWs, newUsers, newVendors] = await Promise.all([
      this.prisma.$queryRaw<Array<{ ok_amount: Prisma.Decimal; ok_count: bigint; fail_count: bigint; all_count: bigint; wht: Prisma.Decimal }>>`
        SELECT COALESCE(SUM(amount) FILTER (WHERE status = 'SUCCESS' AND leg = 'VENDOR'), 0) AS ok_amount,
               COUNT(*) FILTER (WHERE status = 'SUCCESS' AND leg = 'VENDOR') AS ok_count,
               COUNT(*) FILTER (WHERE status IN ('FAILED','REVERSED') AND leg = 'VENDOR') AS fail_count,
               COUNT(*) FILTER (WHERE status IN ('SUCCESS','FAILED','REVERSED') AND leg = 'VENDOR') AS all_count,
               COALESCE(SUM(amount) FILTER (WHERE status = 'SUCCESS' AND leg = 'WHT'), 0) AS wht
        FROM batch_item_payouts
        WHERE COALESCE(completed_at, created_at) >= ${from} AND COALESCE(completed_at, created_at) < ${to}`,
      this.prisma.$queryRaw<Array<{ amount: Prisma.Decimal; cnt: bigint }>>`
        SELECT COALESCE(SUM(amount), 0) AS amount, COUNT(*) AS cnt FROM wallet_topups
        WHERE status = 'SUCCESS' AND source <> 'MANUAL_RECONCILIATION' AND COALESCE(paid_at, created_at) >= ${from} AND COALESCE(paid_at, created_at) < ${to}`,
      this.prisma.$queryRaw<Array<{ c: bigint }>>`
        SELECT COUNT(DISTINCT workspace_id) AS c FROM (
          SELECT workspace_id, COALESCE(completed_at, created_at) AS t FROM batch_item_payouts
          UNION ALL SELECT workspace_id, COALESCE(paid_at, created_at) FROM wallet_topups WHERE status = 'SUCCESS' AND source <> 'MANUAL_RECONCILIATION'
          UNION ALL SELECT workspace_id, created_at FROM batches
        ) x WHERE t >= ${from} AND t < ${to}`,
      this.prisma.$queryRaw<Array<{ c: bigint }>>`
        SELECT COUNT(DISTINCT user_id) AS c FROM audit_log WHERE user_id IS NOT NULL AND created_at >= ${from} AND created_at < ${to}`,
      this.prisma.workspace.count({ where: { createdAt: { gte: from, lt: to } } }),
      this.prisma.user.count({ where: { createdAt: { gte: from, lt: to } } }),
      this.prisma.vendor.count({ where: { createdAt: { gte: from, lt: to } } }),
    ]);
    const p = pay[0];
    const failureDen = n(p.all_count);
    return {
      payoutVolume: n(p.ok_amount),
      payoutCount: n(p.ok_count),
      whtRemitted: n(p.wht),
      topupVolume: n(top[0].amount),
      topupCount: n(top[0].cnt),
      activeWorkspaces: n(ws[0].c),
      activeUsers: n(users[0].c),
      failureRatePct: failureDen ? Math.round((n(p.fail_count) / failureDen) * 1000) / 10 : 0,
      newWorkspaces: newWs,
      newUsers,
      newVendors,
    };
  }

  private async dailySeries(from: Date, to: Date) {
    const rows = await this.prisma.$queryRaw<
      Array<{ day: string; payout_amount: Prisma.Decimal; payout_count: bigint; failed: bigint; topup_amount: Prisma.Decimal; topup_count: bigint; active_users: bigint }>
    >`
      WITH days AS (
        SELECT d::date AS day FROM generate_series((${from} AT TIME ZONE ${TZ})::date, (${to} AT TIME ZONE ${TZ})::date, interval '1 day') d
      ),
      pay AS (
        SELECT (COALESCE(completed_at, created_at) AT TIME ZONE ${TZ})::date AS day,
               COALESCE(SUM(amount) FILTER (WHERE status = 'SUCCESS' AND leg = 'VENDOR'), 0) AS amount,
               COUNT(*) FILTER (WHERE status = 'SUCCESS' AND leg = 'VENDOR') AS cnt,
               COUNT(*) FILTER (WHERE status IN ('FAILED','REVERSED') AND leg = 'VENDOR') AS failed
        FROM batch_item_payouts WHERE COALESCE(completed_at, created_at) >= ${from} AND COALESCE(completed_at, created_at) < ${to} GROUP BY 1
      ),
      top AS (
        SELECT (COALESCE(paid_at, created_at) AT TIME ZONE ${TZ})::date AS day, SUM(amount) AS amount, COUNT(*) AS cnt
        FROM wallet_topups WHERE status = 'SUCCESS' AND source <> 'MANUAL_RECONCILIATION' AND COALESCE(paid_at, created_at) >= ${from} AND COALESCE(paid_at, created_at) < ${to} GROUP BY 1
      ),
      au AS (
        SELECT (created_at AT TIME ZONE ${TZ})::date AS day, COUNT(DISTINCT user_id) AS users
        FROM audit_log WHERE user_id IS NOT NULL AND created_at >= ${from} AND created_at < ${to} GROUP BY 1
      )
      SELECT to_char(days.day, 'YYYY-MM-DD') AS day,
             COALESCE(pay.amount, 0) AS payout_amount, COALESCE(pay.cnt, 0) AS payout_count, COALESCE(pay.failed, 0) AS failed,
             COALESCE(top.amount, 0) AS topup_amount, COALESCE(top.cnt, 0) AS topup_count, COALESCE(au.users, 0) AS active_users
      FROM days LEFT JOIN pay USING (day) LEFT JOIN top USING (day) LEFT JOIN au USING (day)
      ORDER BY days.day`;
    return rows.map((r) => ({
      day: r.day,
      payoutVolume: n(r.payout_amount),
      payoutCount: n(r.payout_count),
      failed: n(r.failed),
      topupVolume: n(r.topup_amount),
      topupCount: n(r.topup_count),
      activeUsers: n(r.active_users),
    }));
  }

  /** Payouts by hour of the Lagos day: when not to deploy. */
  private async hourly(from: Date, to: Date) {
    const rows = await this.prisma.$queryRaw<Array<{ h: number; cnt: bigint; amount: Prisma.Decimal }>>`
      SELECT EXTRACT(HOUR FROM (COALESCE(completed_at, created_at) AT TIME ZONE ${TZ}))::int AS h, COUNT(*) AS cnt, SUM(amount) AS amount
      FROM batch_item_payouts WHERE status = 'SUCCESS' AND leg = 'VENDOR' AND COALESCE(completed_at, created_at) >= ${from} AND COALESCE(completed_at, created_at) < ${to}
      GROUP BY 1`;
    const byHour = new Map(rows.map((r) => [r.h, r]));
    return Array.from({ length: 24 }, (_, h) => ({ hour: h, payoutCount: n(byHour.get(h)?.cnt), payoutVolume: n(byHour.get(h)?.amount) }));
  }

  /** Usage by day of the Lagos week (Mon-Sun): payments made, money paid, and audited actions taken. */
  private async weekdayUsage(from: Date, to: Date) {
    const [pay, act] = await Promise.all([
      this.prisma.$queryRaw<Array<{ d: number; cnt: bigint; amount: Prisma.Decimal }>>`
        SELECT EXTRACT(ISODOW FROM (COALESCE(completed_at, created_at) AT TIME ZONE ${TZ}))::int AS d, COUNT(*) AS cnt, SUM(amount) AS amount
        FROM batch_item_payouts WHERE status = 'SUCCESS' AND leg = 'VENDOR' AND COALESCE(completed_at, created_at) >= ${from} AND COALESCE(completed_at, created_at) < ${to}
        GROUP BY 1`,
      this.prisma.$queryRaw<Array<{ d: number; actions: bigint; users: bigint }>>`
        SELECT EXTRACT(ISODOW FROM (created_at AT TIME ZONE ${TZ}))::int AS d, COUNT(*) AS actions, COUNT(DISTINCT user_id) AS users
        FROM audit_log WHERE user_id IS NOT NULL AND created_at >= ${from} AND created_at < ${to} GROUP BY 1`,
    ]);
    const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    return names.map((day, i) => {
      const p = pay.find((r) => r.d === i + 1);
      const a = act.find((r) => r.d === i + 1);
      return { day, payoutCount: n(p?.cnt), payoutVolume: n(p?.amount), actions: n(a?.actions), activeUsers: n(a?.users) };
    });
  }

  private async workspaces(from: Date, to: Date) {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string; name: string; status: string; plan_tier: string; created_at: Date; members: bigint;
        pay_amount: Prisma.Decimal; pay_count: bigint; fail_count: bigint; all_count: bigint; topup_amount: Prisma.Decimal;
        balance: Prisma.Decimal; last_activity: Date | null; active_users: bigint; active_days: bigint;
      }>
    >`
      SELECT w.id, w.name, w.status::text AS status, w.plan_tier::text AS plan_tier, w.created_at,
        (SELECT COUNT(*) FROM workspace_members m WHERE m.workspace_id = w.id AND m.is_active) AS members,
        COALESCE(p.pay_amount, 0) AS pay_amount, COALESCE(p.pay_count, 0) AS pay_count, COALESCE(p.fail_count, 0) AS fail_count, COALESCE(p.all_count, 0) AS all_count,
        COALESCE(t.amount, 0) AS topup_amount,
        COALESCE((SELECT SUM(amount) FROM wallet_ledger_entries l WHERE l.workspace_id = w.id AND l.status = 'COMPLETED' AND l.provider = 'monnify'), 0) AS balance,
        (SELECT MAX(created_at) FROM audit_log a WHERE a.workspace_id = w.id) AS last_activity,
        COALESCE(au.users, 0) AS active_users, COALESCE(au.days, 0) AS active_days
      FROM workspaces w
      LEFT JOIN LATERAL (
        SELECT SUM(amount) FILTER (WHERE status = 'SUCCESS' AND leg = 'VENDOR') AS pay_amount,
               COUNT(*) FILTER (WHERE status = 'SUCCESS' AND leg = 'VENDOR') AS pay_count,
               COUNT(*) FILTER (WHERE status IN ('FAILED','REVERSED') AND leg = 'VENDOR') AS fail_count,
               COUNT(*) FILTER (WHERE status IN ('SUCCESS','FAILED','REVERSED') AND leg = 'VENDOR') AS all_count
        FROM batch_item_payouts b WHERE b.workspace_id = w.id AND COALESCE(b.completed_at, b.created_at) >= ${from} AND COALESCE(b.completed_at, b.created_at) < ${to}
      ) p ON true
      LEFT JOIN LATERAL (
        SELECT SUM(amount) AS amount FROM wallet_topups x
        WHERE x.workspace_id = w.id AND x.status = 'SUCCESS' AND x.source <> 'MANUAL_RECONCILIATION' AND COALESCE(x.paid_at, x.created_at) >= ${from} AND COALESCE(x.paid_at, x.created_at) < ${to}
      ) t ON true
      LEFT JOIN LATERAL (
        SELECT COUNT(DISTINCT user_id) AS users, COUNT(DISTINCT (a.created_at AT TIME ZONE ${TZ})::date) AS days FROM audit_log a WHERE a.workspace_id = w.id AND a.user_id IS NOT NULL AND a.created_at >= ${from} AND a.created_at < ${to}
      ) au ON true
      ORDER BY COALESCE(p.pay_amount, 0) DESC, w.name`;
    const total = rows.reduce((s, r) => s + n(r.pay_amount), 0);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      planTier: r.plan_tier,
      createdAt: r.created_at,
      members: n(r.members),
      activeUsers: n(r.active_users),
      activeDays: n(r.active_days),
      payoutVolume: n(r.pay_amount),
      payoutCount: n(r.pay_count),
      sharePct: total ? Math.round((n(r.pay_amount) / total) * 1000) / 10 : 0,
      topupVolume: n(r.topup_amount),
      failureRatePct: n(r.all_count) ? Math.round((n(r.fail_count) / n(r.all_count)) * 1000) / 10 : 0,
      balance: n(r.balance),
      lastActivityAt: r.last_activity,
    }));
  }

  /** Batches created in the window and how far they got. */
  private async funnel(from: Date, to: Date) {
    const rows = await this.prisma.$queryRaw<Array<{ created: bigint; approved: bigint; paid: bigint; cancelled: bigint; avg_approve_hours: number | null; avg_pay_hours: number | null }>>`
      SELECT COUNT(*) AS created,
             COUNT(*) FILTER (WHERE approved_at IS NOT NULL) AS approved,
             COUNT(*) FILTER (WHERE payout_status IN ('SUCCESS','PARTIAL')) AS paid,
             COUNT(*) FILTER (WHERE payout_status = 'CANCELLED') AS cancelled,
             AVG(EXTRACT(EPOCH FROM (approved_at - created_at)) / 3600) FILTER (WHERE approved_at IS NOT NULL) AS avg_approve_hours,
             AVG(EXTRACT(EPOCH FROM (disbursed_at - approved_at)) / 3600) FILTER (WHERE disbursed_at IS NOT NULL AND approved_at IS NOT NULL) AS avg_pay_hours
      FROM batches WHERE created_at >= ${from} AND created_at < ${to}`;
    const r = rows[0];
    return {
      created: n(r.created),
      approved: n(r.approved),
      paid: n(r.paid),
      cancelled: n(r.cancelled),
      avgHoursToApprove: r.avg_approve_hours == null ? null : Math.round(Number(r.avg_approve_hours) * 10) / 10,
      avgHoursToPay: r.avg_pay_hours == null ? null : Math.round(Number(r.avg_pay_hours) * 10) / 10,
    };
  }

  private async plans() {
    const [byStatus, byTier] = await Promise.all([
      this.prisma.workspace.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.workspace.groupBy({ by: ['planTier'], _count: { _all: true } }),
    ]);
    return {
      byStatus: byStatus.map((s) => ({ key: s.status, count: s._count._all })),
      byPlanTier: byTier.map((s) => ({ key: s.planTier, count: s._count._all })),
    };
  }

  /** Right-now operational checks (independent of the chosen range). */
  private async health() {
    const stuckBefore = new Date(Date.now() - STUCK_MINUTES * 60_000);
    const dormantBefore = new Date(Date.now() - DORMANT_DAYS * 86_400_000);
    const day = new Date(Date.now() - 86_400_000);
    const [stuck, unconfirmed, failures, ledger, dormant, clientErrors, topupsPending, wallets] = await Promise.all([
      this.prisma.batchItemPayout.findMany({
        where: { status: { in: ['PENDING', 'PROCESSING'] }, createdAt: { lt: stuckBefore } },
        orderBy: { createdAt: 'asc' },
        take: 20,
        select: { id: true, reference: true, amount: true, status: true, createdAt: true, workspace: { select: { name: true } } },
      }),
      this.prisma.batchItemPayout.count({ where: { status: 'FAILED', statusCheckedAt: null, createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } } }),
      this.prisma.batchItemPayout.findMany({
        where: { status: { in: ['FAILED', 'REVERSED'] }, leg: 'VENDOR' },
        orderBy: { updatedAt: 'desc' },
        take: 15,
        select: { id: true, reference: true, amount: true, status: true, failureReason: true, destinationAccountName: true, updatedAt: true, workspace: { select: { name: true } } },
      }),
      this.prisma.$queryRaw<Array<{ total: Prisma.Decimal; pending: bigint }>>`
        SELECT COALESCE(SUM(amount) FILTER (WHERE status = 'COMPLETED' AND provider = 'monnify'), 0) AS total, COUNT(*) FILTER (WHERE status = 'PENDING') AS pending FROM wallet_ledger_entries`,
      this.prisma.$queryRaw<Array<{ id: string; name: string; last: Date | null }>>`
        SELECT w.id, w.name, (SELECT MAX(created_at) FROM audit_log a WHERE a.workspace_id = w.id) AS last
        FROM workspaces w WHERE w.status = 'ACTIVE'
          AND COALESCE((SELECT MAX(created_at) FROM audit_log a WHERE a.workspace_id = w.id), w.created_at) < ${dormantBefore}
        ORDER BY last NULLS FIRST LIMIT 20`,
      this.prisma.clientError.count({ where: { createdAt: { gte: day } } }),
      this.prisma.walletTopup.count({ where: { status: { in: ['PENDING', 'PROCESSING'] }, createdAt: { lt: stuckBefore } } }),
      this.prisma.$queryRaw<Array<{ negative: bigint }>>`
        SELECT COUNT(*) AS negative FROM (
          SELECT workspace_id FROM wallet_ledger_entries WHERE status = 'COMPLETED' AND provider = 'monnify' GROUP BY workspace_id HAVING SUM(amount) < -0.5
        ) x`,
    ]);
    return {
      stuckMinutes: STUCK_MINUTES,
      stuckPayouts: stuck.map((p) => ({ id: p.id, reference: p.reference, amount: n(p.amount), status: p.status, createdAt: p.createdAt, workspace: p.workspace.name })),
      unconfirmedFailures30d: unconfirmed,
      recentFailures: failures.map((p) => ({
        id: p.id, reference: p.reference, amount: n(p.amount), status: p.status, reason: p.failureReason, payee: p.destinationAccountName, at: p.updatedAt, workspace: p.workspace.name,
      })),
      ledgerTotal: n(ledger[0].total),
      pendingLedgerEntries: n(ledger[0].pending),
      negativeWallets: n(wallets[0].negative),
      stuckTopups: topupsPending,
      clientErrors24h: clientErrors,
      dormantDays: DORMANT_DAYS,
      dormantWorkspaces: dormant.map((d) => ({ id: d.id, name: d.name, lastActivityAt: d.last })),
    };
  }
}
