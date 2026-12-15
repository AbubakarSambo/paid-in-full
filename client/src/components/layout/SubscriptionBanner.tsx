import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Clock, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { usePermissions } from '@/lib/permissions'
import { pifBillingApi } from '@/lib/api/shell'
import type { SubscriptionAccess } from '@/types/shell'

const QUERY_KEY = ['billing', 'pif']

const when = (days: number | null) => (days === null ? 'soon' : days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`)

/** Copy for each state; null = show nothing. */
function bannerCopy(a: SubscriptionAccess | undefined, isAdmin: boolean) {
  if (!a || a.state === 'ok') return null
  const act = isAdmin ? 'See your subscription' : 'Ask your workspace admin to renew'
  switch (a.state) {
    case 'read_only':
      return {
        tone: 'red' as const,
        title: 'Your subscription has expired — the workspace is read-only.',
        body: 'You can view everything, but you cannot create, change, approve or pay anything until it is renewed.',
        act,
      }
    case 'overdue_grace':
      return {
        tone: 'orange' as const,
        title: 'Your subscription payment is overdue.',
        body: `The workspace becomes read-only ${when(a.daysLeft)} unless it is paid.`,
        act,
      }
    case 'trial_ending':
      return { tone: 'orange' as const, title: `Your trial ends ${when(a.daysLeft)}.`, body: 'After that the workspace becomes read-only until a subscription is active.', act }
    default:
      return { tone: 'orange' as const, title: `Your subscription is due ${when(a.daysLeft)}.`, body: 'Pay before then to avoid any interruption.', act }
  }
}

/** Shown on every workspace page: read-only now, or an end date within a week. Warnings can be dismissed for the day. */
export function SubscriptionBanner() {
  const qc = useQueryClient()
  const { isAdmin } = usePermissions()
  const dayKey = `sub-banner-dismissed:${new Date().toISOString().slice(0, 10)}`
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem(dayKey) === '1')
  const { data } = useQuery({ queryKey: QUERY_KEY, queryFn: pifBillingApi.get, staleTime: 5 * 60_000, retry: false })

  // A write refused for an expired subscription means the banner should show now, not at the next poll.
  useEffect(() => {
    const refresh = () => qc.invalidateQueries({ queryKey: QUERY_KEY })
    window.addEventListener('subscription-expired', refresh)
    return () => window.removeEventListener('subscription-expired', refresh)
  }, [qc])

  const copy = bannerCopy(data?.access, isAdmin)
  if (!copy) return null
  const readOnly = data?.access.readOnly
  if (!readOnly && dismissed) return null

  const Icon = readOnly ? AlertTriangle : Clock
  return (
    <div
      role={readOnly ? 'alert' : 'status'}
      className={cn(
        'border-b px-4 py-2 text-sm md:px-6',
        copy.tone === 'red' ? 'border-red/40 bg-red/10 text-red' : 'border-orange/40 bg-orange/10 text-orange',
      )}
    >
      <div className="mx-auto flex max-w-[1400px] items-center gap-3">
        <Icon size={16} className="shrink-0" />
        <p className="min-w-0 flex-1">
          <span className="font-semibold">{copy.title}</span> <span className="text-foreground/80">{copy.body}</span>{' '}
          {isAdmin ? (
            <Link to="/app/settings#subscription" className="font-semibold underline underline-offset-2">
              {copy.act}
            </Link>
          ) : (
            <span className="font-semibold">{copy.act}.</span>
          )}
        </p>
        {!readOnly && (
          <button
            type="button"
            aria-label="Dismiss for today"
            className="shrink-0 rounded p-1 hover:bg-foreground/10"
            onClick={() => {
              sessionStorage.setItem(dayKey, '1')
              setDismissed(true)
            }}
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  )
}
