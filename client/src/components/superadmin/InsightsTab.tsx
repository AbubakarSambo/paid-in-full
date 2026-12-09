import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps, type TooltipValueType } from 'recharts'
import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import { superAdminApi } from '@/lib/api/shell'
import { naira, nairaShort, SERIES_PRIMARY, SERIES_SECONDARY } from '@/components/reports/format'
import { axisTick, ChartTooltip, EmptyState, gridStroke, KpiSkeletonRow, KpiTile, Legend, Panel, TableScroll, td, tdNum, th, thNum } from '@/components/reports/primitives'
import { timeAgo } from '@/components/layout/shellStore'
import { cn } from '@/lib/utils'
import type { InsightMetric, PlatformInsights } from '@/types/shell'

type Tip = TooltipContentProps<TooltipValueType, string | number>
const RANGES = [7, 30, 90] as const
const shortDay = (d: string) => {
  const [, m, day] = d.split('-')
  return `${day}/${m}`
}
const num = (n: number) => n.toLocaleString('en-NG')

function Delta({ m, invert }: { m: InsightMetric; invert?: boolean }) {
  if (m.changePct == null) return <span>new vs previous period</span>
  const up = m.changePct > 0
  const good = m.changePct === 0 ? null : invert ? !up : up
  return (
    <span className={cn(good === true && 'text-green', good === false && 'text-orange')}>
      {up ? '▲' : m.changePct < 0 ? '▼' : '–'} {Math.abs(m.changePct)}% <span className="text-text-dim">vs previous</span>
    </span>
  )
}

/** SUPER_ADMIN only: platform-wide usage, money trends, per-workspace table and live health. */
export default function InsightsTab() {
  const [days, setDays] = useState<number>(30)
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['super-admin', 'insights', days],
    queryFn: () => superAdminApi.insights(days),
    staleTime: 60_000,
  })

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-xl border border-border bg-card p-0.5">
          {RANGES.map((r) => (
            <button
              key={r}
              onClick={() => setDays(r)}
              className={cn('rounded-lg px-3 py-1.5 text-xs font-semibold', days === r ? 'bg-gold text-black' : 'text-text-dim hover:text-foreground')}
            >
              {r}d
            </button>
          ))}
        </div>
        <button onClick={() => refetch()} className="rounded-xl border border-border px-3 py-1.5 text-xs font-semibold text-text-dim hover:text-foreground">
          {isFetching ? 'Refreshing…' : 'Refresh'}
        </button>
        {data && <span className="text-xs text-text-dim">Updated {timeAgo(data.generatedAt)} · days are Lagos time · compared with the {days} days before</span>}
      </div>

      {isLoading && <KpiSkeletonRow count={4} />}
      {isError && <EmptyState title="Could not load insights" hint="Try Refresh. If it keeps failing, check the API logs." />}
      {data && <Body d={data} />}
    </div>
  )
}

function Body({ d }: { d: PlatformInsights }) {
  const h = d.headline
  return (
    <>
      <Health d={d} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile tone="gold" label="Paid out" value={naira(h.payoutVolume.value)} sub={<Delta m={h.payoutVolume} />} />
        <KpiTile label="Payments" value={num(h.payoutCount.value)} sub={<Delta m={h.payoutCount} />} />
        <KpiTile label="Top-ups in" value={naira(h.topupVolume.value)} sub={<Delta m={h.topupVolume} />} />
        <KpiTile
          label="Failure rate"
          tone={h.failureRatePct.value > 5 ? 'orange' : undefined}
          value={`${h.failureRatePct.value}%`}
          sub={<Delta m={h.failureRatePct} invert />}
        />
        <KpiTile label="Active workspaces" value={num(h.activeWorkspaces.value)} sub={<Delta m={h.activeWorkspaces} />} />
        <KpiTile label="Active users" value={num(h.activeUsers.value)} sub={<span className="text-text-dim">took an audited action</span>} />
        <KpiTile label="New workspaces / users" value={`${h.newWorkspaces.value} / ${h.newUsers.value}`} sub={<span className="text-text-dim">{h.newVendors.value} new vendors</span>} />
        <KpiTile label="WHT remitted" value={naira(h.whtRemitted.value)} sub={<Delta m={h.whtRemitted} />} />
      </div>

      <Money d={d} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Activity d={d} />
        <Hours d={d} />
      </div>
      <Weekdays d={d} />
      <Workspaces d={d} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Funnel d={d} />
        <Plans d={d} />
      </div>
    </>
  )
}

// ─── Health ────────────────────────────────────────────────────────────────

function Health({ d }: { d: PlatformInsights }) {
  const x = d.health
  const issues = x.stuckPayouts.length + x.stuckTopups + x.negativeWallets + x.unconfirmedFailures30d
  return (
    <Panel
      title="Health right now"
      actions={
        issues === 0 ? (
          <span className="flex items-center gap-1.5 text-xs font-semibold text-green">
            <CheckCircle2 size={14} /> All clear
          </span>
        ) : (
          <span className="flex items-center gap-1.5 text-xs font-semibold text-orange">
            <AlertTriangle size={14} /> {issues} to look at
          </span>
        )
      }
    >
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-6">
        <Stat label={`Stuck > ${x.stuckMinutes} min`} value={x.stuckPayouts.length} bad={x.stuckPayouts.length > 0} />
        <Stat label="Unconfirmed failures (30d)" value={x.unconfirmedFailures30d} bad={x.unconfirmedFailures30d > 0} />
        <Stat label="Stuck top-ups" value={x.stuckTopups} bad={x.stuckTopups > 0} />
        <Stat label="Negative wallets" value={x.negativeWallets} bad={x.negativeWallets > 0} />
        <Stat label="Client errors (24h)" value={x.clientErrors24h} />
        <Stat label="Ledger total (compare with Monnify)" value={naira(x.ledgerTotal)} />
      </div>

      {x.stuckPayouts.length > 0 && (
        <TableScroll className="mt-4">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={th}>Stuck payout</th>
                <th className={th}>Workspace</th>
                <th className={thNum}>Amount</th>
                <th className={th}>Status</th>
                <th className={th}>Since</th>
              </tr>
            </thead>
            <tbody>
              {x.stuckPayouts.map((p) => (
                <tr key={p.id} className="border-t border-border">
                  <td className={cn(td, 'font-mono text-xs')}>{p.reference}</td>
                  <td className={td}>{p.workspace}</td>
                  <td className={tdNum}>{naira(p.amount)}</td>
                  <td className={td}>{p.status}</td>
                  <td className={td}>{timeAgo(p.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}

      <details className="mt-4 text-sm">
        <summary className="cursor-pointer text-xs font-semibold text-text-dim hover:text-foreground">Recent failed or reversed payouts ({x.recentFailures.length})</summary>
        {x.recentFailures.length === 0 ? (
          <p className="mt-2 text-xs text-text-dim">None.</p>
        ) : (
          <TableScroll className="mt-2">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className={th}>When</th>
                  <th className={th}>Workspace</th>
                  <th className={th}>Payee</th>
                  <th className={thNum}>Amount</th>
                  <th className={th}>Status</th>
                  <th className={th}>Reason</th>
                </tr>
              </thead>
              <tbody>
                {x.recentFailures.map((p) => (
                  <tr key={p.id} className="border-t border-border">
                    <td className={td}>{timeAgo(p.at)}</td>
                    <td className={td}>{p.workspace}</td>
                    <td className={td}>{p.payee ?? '—'}</td>
                    <td className={tdNum}>{naira(p.amount)}</td>
                    <td className={td}>{p.status}</td>
                    <td className={cn(td, 'max-w-[320px] truncate whitespace-normal text-text-dim')}>{p.reason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </details>

      {x.dormantWorkspaces.length > 0 && (
        <p className="mt-4 text-xs text-text-dim">
          <span className="font-semibold text-foreground">Dormant ({x.dormantDays}+ days, status Active):</span> {x.dormantWorkspaces.map((w) => w.name).join(', ')}
        </p>
      )}
    </Panel>
  )
}

function Stat({ label, value, bad }: { label: string; value: React.ReactNode; bad?: boolean }) {
  return (
    <div className="rounded-xl border border-border bg-surface2 p-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-dim">{label}</p>
      <p className={cn('mt-1 font-display text-lg font-bold tabular-nums', bad ? 'text-orange' : 'text-foreground')}>{value}</p>
    </div>
  )
}

// ─── Charts ────────────────────────────────────────────────────────────────

function Money({ d }: { d: PlatformInsights }) {
  const series = [
    { key: 'payoutVolume', name: 'Paid out', color: SERIES_PRIMARY },
    { key: 'topupVolume', name: 'Top-ups', color: SERIES_SECONDARY },
  ]
  return (
    <Panel title="Money in and out, per day" actions={<Legend items={series} />}>
      <div className="h-[280px]">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={d.series} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} barGap={2} barCategoryGap="20%">
            <CartesianGrid vertical={false} stroke={gridStroke} />
            <XAxis dataKey="day" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={false} minTickGap={16} />
            <YAxis tick={axisTick} axisLine={false} tickLine={false} tickFormatter={nairaShort} width={60} />
            <Tooltip
              cursor={{ fill: 'var(--surface2)' }}
              content={({ active, payload, label }: Tip) => (
                <ChartTooltip
                  active={active}
                  label={String(label ?? '')}
                  rows={series.map((s) => ({ name: s.name, color: s.color, value: Number(payload?.[0]?.payload?.[s.key] ?? 0) }))}
                />
              )}
            />
            {series.map((s) => (
              <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} radius={[3, 3, 0, 0]} maxBarSize={22} isAnimationActive={false} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  )
}

function CountTip({ active, label, rows }: { active?: boolean; label?: string; rows: Array<{ name: string; color: string; value: number }> }) {
  if (!active) return null
  return (
    <div className="min-w-[160px] rounded-xl border border-border bg-popover px-3 py-2 text-xs shadow-lg">
      <div className="mb-1.5 font-semibold text-foreground">{label}</div>
      {rows.map((r) => (
        <div key={r.name} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-2 text-text-dim">
            <span className="inline-block h-2.5 w-2.5 rounded-[3px]" style={{ background: r.color }} />
            {r.name}
          </span>
          <span className="tabular-nums text-foreground">{num(r.value)}</span>
        </div>
      ))}
    </div>
  )
}

function Activity({ d }: { d: PlatformInsights }) {
  const series = [
    { key: 'payoutCount', name: 'Payments', color: SERIES_PRIMARY },
    { key: 'activeUsers', name: 'Active users', color: SERIES_SECONDARY },
  ]
  return (
    <Panel title="Payments and active users, per day" actions={<Legend items={series} />}>
      <div className="h-[240px]">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={d.series} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={gridStroke} />
            <XAxis dataKey="day" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={false} minTickGap={16} />
            <YAxis tick={axisTick} axisLine={false} tickLine={false} width={40} allowDecimals={false} />
            <Tooltip
              content={({ active, payload, label }: Tip) => (
                <CountTip active={active} label={String(label ?? '')} rows={series.map((s) => ({ name: s.name, color: s.color, value: Number(payload?.[0]?.payload?.[s.key] ?? 0) }))} />
              )}
            />
            {series.map((s) => (
              <Line key={s.key} type="monotone" dataKey={s.key} stroke={s.color} strokeWidth={2} dot={false} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  )
}

function Hours({ d }: { d: PlatformInsights }) {
  return (
    <Panel title="Payments by hour of day (Lagos)" meta="Quiet hours are the safe time to deploy">
      <div className="h-[240px]">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={d.hours} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} barCategoryGap="12%">
            <CartesianGrid vertical={false} stroke={gridStroke} />
            <XAxis dataKey="hour" tickFormatter={(v) => `${v}h`} tick={axisTick} axisLine={false} tickLine={false} interval={2} />
            <YAxis tick={axisTick} axisLine={false} tickLine={false} width={40} allowDecimals={false} />
            <Tooltip
              cursor={{ fill: 'var(--surface2)' }}
              content={({ active, payload, label }: Tip) => (
                <CountTip
                  active={active}
                  label={`${label}:00`}
                  rows={[{ name: 'Payments', color: SERIES_PRIMARY, value: Number(payload?.[0]?.payload?.payoutCount ?? 0) }]}
                />
              )}
            />
            <Bar dataKey="payoutCount" fill={SERIES_PRIMARY} radius={[3, 3, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  )
}

function Weekdays({ d }: { d: PlatformInsights }) {
  const rows = d.weekdays
  return (
    <Panel title="Usage by day of the week (Lagos)" meta="Payments made and money paid out on each weekday, plus how many people did something">
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="h-[240px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} barCategoryGap="20%">
              <CartesianGrid vertical={false} stroke={gridStroke} />
              <XAxis dataKey="day" tick={axisTick} axisLine={false} tickLine={false} />
              <YAxis tick={axisTick} axisLine={false} tickLine={false} width={40} allowDecimals={false} />
              <Tooltip
                cursor={{ fill: 'var(--surface2)' }}
                content={({ active, label, payload }: Tip) => (
                  <CountTip
                    active={active}
                    label={String(label)}
                    rows={[
                      { name: 'Payments', color: SERIES_PRIMARY, value: Number(payload?.[0]?.payload?.payoutCount ?? 0) },
                      { name: 'People active', color: SERIES_SECONDARY, value: Number(payload?.[0]?.payload?.activeUsers ?? 0) },
                    ]}
                  />
                )}
              />
              <Bar dataKey="payoutCount" fill={SERIES_PRIMARY} radius={[3, 3, 0, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <TableScroll>
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={th}>Day</th>
                <th className={thNum}>Payments</th>
                <th className={thNum}>Paid out</th>
                <th className={thNum}>People active</th>
                <th className={thNum}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {d.weekdays.map((w) => (
                <tr key={w.day} className="border-t border-border">
                  <td className={cn(td, 'font-semibold text-foreground')}>{w.day}</td>
                  <td className={tdNum}>{num(w.payoutCount)}</td>
                  <td className={tdNum}>{naira(w.payoutVolume)}</td>
                  <td className={tdNum}>{num(w.activeUsers)}</td>
                  <td className={tdNum}>{num(w.actions)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </div>
    </Panel>
  )
}

// ─── Tables ────────────────────────────────────────────────────────────────

function Workspaces({ d }: { d: PlatformInsights }) {
  const rows = d.workspaces.filter((w) => w.payoutCount > 0 || w.topupVolume > 0 || w.activeUsers > 0 || w.status === 'ACTIVE')
  return (
    <Panel title={`Workspaces (${rows.length})`} meta={`Last ${d.range.days} days, sorted by amount paid. Balance is the ledger balance now.`}>
      <TableScroll>
        <table className="w-full min-w-[980px] text-sm">
          <thead>
            <tr>
              <th className={th}>Workspace</th>
              <th className={th}>Plan / status</th>
              <th className={thNum}>Paid out</th>
              <th className={thNum}>Share</th>
              <th className={thNum}>Payments</th>
              <th className={thNum}>Top-ups</th>
              <th className={thNum}>Failure</th>
              <th className={thNum}>Balance</th>
              <th className={thNum}>Users (active / total)</th>
              <th className={thNum}>Active days</th>
              <th className={th}>Last activity</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((w) => (
              <tr key={w.id} className="border-t border-border">
                <td className={cn(td, 'font-semibold text-foreground')}>{w.name}</td>
                <td className={cn(td, 'text-text-dim')}>
                  {w.planTier.toLowerCase()} · {w.status.toLowerCase()}
                </td>
                <td className={tdNum}>{naira(w.payoutVolume)}</td>
                <td className={tdNum}>{w.sharePct}%</td>
                <td className={tdNum}>{num(w.payoutCount)}</td>
                <td className={tdNum}>{naira(w.topupVolume)}</td>
                <td className={cn(tdNum, w.failureRatePct > 5 && 'text-orange')}>{w.failureRatePct}%</td>
                <td className={cn(tdNum, w.balance < 0 && 'text-orange')}>{naira(w.balance)}</td>
                <td className={tdNum}>
                  {w.activeUsers} / {w.members}
                </td>
                <td className={tdNum}>
                  {w.activeDays} / {d.range.days}
                </td>
                <td className={cn(td, 'text-text-dim')}>{w.lastActivityAt ? timeAgo(w.lastActivityAt) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </Panel>
  )
}

function Funnel({ d }: { d: PlatformInsights }) {
  const f = d.funnel
  const steps = [
    { label: 'Batches created', n: f.created },
    { label: 'Approved', n: f.approved },
    { label: 'Paid (fully or partly)', n: f.paid },
  ]
  const max = Math.max(f.created, 1)
  return (
    <Panel title="Batch funnel" meta={`Batches created in the last ${d.range.days} days`}>
      <div className="space-y-3">
        {steps.map((s) => (
          <div key={s.label}>
            <div className="mb-1 flex justify-between text-xs">
              <span className="text-text-dim">{s.label}</span>
              <span className="tabular-nums text-foreground">
                {num(s.n)} <span className="text-text-dim">({Math.round((s.n / max) * 100)}%)</span>
              </span>
            </div>
            <div className="h-2 rounded-full bg-surface2">
              <div className="h-2 rounded-full bg-gold" style={{ width: `${(s.n / max) * 100}%` }} />
            </div>
          </div>
        ))}
      </div>
      <p className="mt-4 text-xs text-text-dim">
        {f.cancelled} cancelled · average {f.avgHoursToApprove ?? '—'}h to approve · {f.avgHoursToPay ?? '—'}h from approval to paid
      </p>
    </Panel>
  )
}

function PlanGroup({ title, items }: { title: string; items: Array<{ key: string; count: number }> }) {
  return (
    <div>
      <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-text-dim">{title}</p>
      <div className="flex flex-wrap gap-2">
        {items.map((i) => (
          <span key={i.key} className="rounded-full border border-border bg-surface2 px-3 py-1 text-xs">
            {i.key.toLowerCase()} <span className="font-bold tabular-nums text-foreground">{i.count}</span>
          </span>
        ))}
      </div>
    </div>
  )
}

function Plans({ d }: { d: PlatformInsights }) {
  return (
    <Panel title="Workspaces by plan and status" meta="All workspaces, not just the selected range">
      <div className="space-y-4">
        <PlanGroup title="Status" items={d.plans.byStatus} />
        <PlanGroup title="Plan tier" items={d.plans.byPlanTier} />
      </div>
    </Panel>
  )
}
