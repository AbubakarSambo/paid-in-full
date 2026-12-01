import { AlertTriangle, CheckCircle2, Clock, Loader2, XCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { DisburseResultLine, LineResultLabel } from '@/types/batches'
import { nairaExact } from './shared'

export interface SentLine {
  itemId: string
  vendorName: string
  amount: number
}

const STATE: Record<LineResultLabel | 'QUEUED', { label: string; cls: string; icon: typeof CheckCircle2 }> = {
  QUEUED: { label: 'Queued', cls: 'text-text-muted', icon: Clock },
  AWAITING_CONFIRMATION: { label: 'Awaiting confirmation', cls: 'text-gold', icon: Loader2 },
  PAID: { label: 'Paid', cls: 'text-green', icon: CheckCircle2 },
  FAILED: { label: 'Failed — not paid', cls: 'text-red', icon: XCircle },
  SKIPPED: { label: 'Skipped', cls: 'text-orange', icon: AlertTriangle },
}

/** Line-by-line progress while a payment is being sent. A line is only ticked once the payout ledger says it is paid. */
export function PayoutProgress({ lines, outcomes }: { lines: SentLine[]; outcomes: Map<string, DisburseResultLine> }) {
  const count = (r: LineResultLabel) => lines.filter((l) => outcomes.get(l.itemId)?.result === r).length
  const paid = count('PAID')
  const failed = count('FAILED')
  const done = paid + failed + count('SKIPPED')

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm text-text-dim" aria-live="polite">
          <span className="font-semibold text-foreground">
            {paid} of {lines.length} confirmed paid
          </span>
          {failed > 0 && <span className="text-red"> · {failed} failed</span>}
        </p>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-secondary">
          <div className="h-full bg-gold transition-all duration-300" style={{ width: `${lines.length ? (done / lines.length) * 100 : 0}%` }} />
        </div>
      </div>
      <ul className="divide-y divide-border rounded-xl border border-border">
        {lines.map((l) => {
          const outcome = outcomes.get(l.itemId)
          const state = STATE[outcome?.result ?? 'QUEUED']
          const Icon = state.icon
          return (
            <li key={l.itemId} className="flex items-start gap-3 px-3 py-2 text-sm">
              <Icon size={16} className={cn('mt-0.5 shrink-0', state.cls, outcome?.result === 'AWAITING_CONFIRMATION' && 'animate-spin')} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-3">
                  <span className="truncate">{l.vendorName}</span>
                  <span className="shrink-0 font-mono tabular-nums text-text-dim">{nairaExact(l.amount)}</span>
                </div>
                <p className={cn('text-xs', state.cls)}>
                  {state.label}
                  {outcome?.result === 'FAILED' && outcome.message && <span className="text-text-dim"> · {outcome.message}</span>}
                </p>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
