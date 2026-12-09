import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { superAdminApi } from '@/lib/api/shell'
import { EmptyState, KpiSkeletonRow, Panel, TableScroll, td, tdNum, th, thNum } from '@/components/reports/primitives'
import { timeAgo } from '@/components/layout/shellStore'
import { cn } from '@/lib/utils'
import type { PlatformUsage } from '@/types/shell'

const RANGES = [7, 30, 90] as const
const QUIET_DAYS = 14

const ago = (d: number | null) => (d == null ? 'never' : d === 0 ? 'today' : `${d}d ago`)

/** Money-free usage for support staff: who is using the platform, how often, and who has gone quiet. */
export default function UsageTab() {
  const [days, setDays] = useState<number>(30)
  const [quietOnly, setQuietOnly] = useState(false)
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['super-admin', 'usage', days],
    queryFn: () => superAdminApi.usage(days),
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
        <label className="flex items-center gap-1.5 text-xs text-text-dim">
          <input type="checkbox" checked={quietOnly} onChange={(e) => setQuietOnly(e.target.checked)} />
          Only show quiet clients ({QUIET_DAYS}+ days without activity)
        </label>
        {data && <span className="text-xs text-text-dim">Updated {timeAgo(data.generatedAt)} · days are Lagos time</span>}
      </div>
      {isLoading && <KpiSkeletonRow count={4} />}
      {isError && <EmptyState title="Could not load usage" hint="Try Refresh." />}
      {data && <Body d={data} quietOnly={quietOnly} />}
    </div>
  )
}

function Body({ d, quietOnly }: { d: PlatformUsage; quietOnly: boolean }) {
  const rows = d.workspaces.filter((w) => w.status !== 'DEAD').filter((w) => !quietOnly || w.daysSinceActivity == null || w.daysSinceActivity >= QUIET_DAYS)
  return (
    <>
      <Panel title="Usage by day of the week (Lagos)" meta="Payments made and people active on each weekday">
        <TableScroll>
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={th}>Day</th>
                <th className={thNum}>Payments</th>
                <th className={thNum}>People active</th>
                <th className={thNum}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {d.weekdays.map((w) => (
                <tr key={w.day} className="border-t border-border">
                  <td className={cn(td, 'font-semibold text-foreground')}>{w.day}</td>
                  <td className={tdNum}>{w.payoutCount}</td>
                  <td className={tdNum}>{w.activeUsers}</td>
                  <td className={tdNum}>{w.actions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </Panel>
      <Panel
        title={`Clients (${rows.length})`}
        meta={`Last ${d.range.days} days. Active days = days someone did something. Quiet clients are worth a call. Dead workspaces are hidden.`}
      >
        <TableScroll>
          <table className="w-full min-w-[900px] text-sm">
            <thead>
              <tr>
                <th className={th}>Client</th>
                <th className={th}>Plan / status</th>
                <th className={thNum}>Active days</th>
                <th className={thNum}>People (active / total)</th>
                <th className={thNum}>Payments</th>
                <th className={thNum}>Failed</th>
                <th className={th}>Last activity</th>
                <th className={th}>Last payment</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => {
                const quiet = w.daysSinceActivity == null || w.daysSinceActivity >= QUIET_DAYS
                return (
                  <tr key={w.id} className="border-t border-border">
                    <td className={cn(td, 'font-semibold text-foreground')}>{w.name}</td>
                    <td className={cn(td, 'text-text-dim')}>{w.planTier.toLowerCase()} · {w.status.toLowerCase()}</td>
                    <td className={tdNum}>
                      {w.activeDays} / {d.range.days}
                    </td>
                    <td className={tdNum}>
                      {w.activeUsers} / {w.members}
                    </td>
                    <td className={tdNum}>{w.paymentCount}</td>
                    <td className={cn(tdNum, w.failedCount > 0 && 'text-orange')}>{w.failedCount}</td>
                    <td className={cn(td, quiet ? 'text-orange' : 'text-text-dim')}>{ago(w.daysSinceActivity)}</td>
                    <td className={cn(td, 'text-text-dim')}>{ago(w.daysSincePayment)}</td>
                  </tr>
                )
              })}
              {rows.length === 0 && (
                <tr>
                  <td className={td} colSpan={8}>
                    Nothing to show.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </TableScroll>
      </Panel>
    </>
  )
}
