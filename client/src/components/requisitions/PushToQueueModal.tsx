import { useEffect, useState } from 'react'
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Info } from 'lucide-react'
import { Modal } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { formatNaira, formatRatePct } from '@/lib/money'
import { whtApi } from '@/lib/api/spend'
import { usePermissions } from '@/lib/permissions'
import { computeWht } from '@/components/shared/WhtPanel'
import { requisitionKeys, requisitionsApi } from '@/lib/api/requisitions'
import { apiErrorMessage, apiErrors, queueKeys } from '@/lib/api/queue'
import type { RequisitionRow } from '@/types/requisitions'
import { ModalFooter, monthISO, useQueueLookups } from '@/components/queue/common'

interface Line {
  payCategoryId: string
  coaTagId: string
  costCenterId: string
  locationId: string
  pnlPeriod: string
  /** WHT picked by hand; null = use the vendor / COA rate. */
  wht: number | null
}

const WHT_PICKS = [
  { label: 'Goods 2%', rate: 0.02 },
  { label: 'Professional 5%', rate: 0.05 },
]

function WhtChips({ value, onPick }: { value: number | null; onPick: (rate: number | null) => void }) {
  return (
    <>
      {WHT_PICKS.map((p) => (
        <button
          key={p.rate}
          type="button"
          aria-pressed={value === p.rate}
          onClick={() => onPick(value === p.rate ? null : p.rate)}
          className={cn(
            'rounded-full border px-2 py-0.5 text-[11px]',
            value === p.rate ? 'border-gold bg-gold/15 text-gold' : 'border-border text-text-dim hover:border-gold hover:text-gold',
          )}
        >
          {p.label}
        </button>
      ))}
    </>
  )
}

const sel = 'h-9 w-full rounded-md border border-input bg-card px-2 text-xs focus:border-gold focus:outline-none disabled:opacity-50'

/** "Accounts assigns the payment category, chart of accounts" — per line, with Apply to all. */
export function PushToQueueModal({ rows, onClose, onDone }: { rows: RequisitionRow[] | null; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient()
  const { activeCategories, costCenters } = useQueueLookups()
  const { canApprove } = usePermissions()
  const [lines, setLines] = useState<Record<string, Line>>({})
  const [all, setAll] = useState<Line>({ payCategoryId: '', coaTagId: '', costCenterId: '', locationId: '', pnlPeriod: monthISO(), wht: null })
  const [errors, setErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!rows) return
    setErrors({})
    setLines(
      Object.fromEntries(
        rows.map((r) => [
          r.id,
          {
            payCategoryId: r.payCategoryId ?? '',
            coaTagId: r.coaTagId ?? '',
            costCenterId: r.costCenterId ?? '',
            locationId: r.locationId ?? '',
            pnlPeriod: String(r.date).slice(0, 7) || monthISO(),
            wht: null,
          },
        ]),
      ),
    )
  }, [rows])

  const setLine = (id: string, patch: Partial<Line>) => setLines((ls) => ({ ...ls, [id]: { ...ls[id], ...patch } }))
  const applyAll = () =>
    setLines((ls) =>
      Object.fromEntries(
        Object.entries(ls).map(([id, l]) => [
          id,
          {
            payCategoryId: all.payCategoryId || l.payCategoryId,
            coaTagId: all.payCategoryId ? all.coaTagId : l.coaTagId,
            costCenterId: all.costCenterId || l.costCenterId,
            locationId: all.costCenterId ? all.locationId : l.locationId,
            pnlPeriod: all.pnlPeriod || l.pnlPeriod,
            wht: all.wht ?? l.wht,
          },
        ]),
      ),
    )

  const push = useMutation({
    mutationFn: () =>
      requisitionsApi.pushToQueue(
        (rows ?? []).map((r) => {
          const l = lines[r.id]
          return {
            requisitionId: r.id,
            payCategoryId: l.payCategoryId || undefined,
            coaTagId: l.coaTagId || undefined,
            costCenterId: l.costCenterId || undefined,
            locationId: l.locationId || undefined,
            pnlPeriod: l.pnlPeriod || undefined,
            whtRateOverride: canApprove ? (l.wht ?? undefined) : undefined,
          }
        }),
      ),
    onSuccess: (res) => {
      toast.success(`${res.pushed.length} requisition${res.pushed.length === 1 ? '' : 's'} pushed to the queue`)
      qc.invalidateQueries({ queryKey: requisitionKeys.all })
      qc.invalidateQueries({ queryKey: queueKeys.all })
      onDone()
    },
    onError: (e) => {
      const errs = apiErrors<{ lines?: { requisitionId: string; error: string }[] }>(e)?.lines
      if (errs?.length) setErrors(Object.fromEntries(errs.map((x) => [x.requisitionId, x.error])))
      toast.error(apiErrorMessage(e))
    },
  })

  const ready = (rows ?? []).every((r) => lines[r.id]?.payCategoryId && lines[r.id]?.coaTagId)
  const total = (rows ?? []).reduce((s, r) => s + Number(r.total), 0)

  // What the server will apply to each line when nothing is picked by hand.
  const resolved = useQueries({
    queries: (rows ?? []).map((r) => {
      const l = lines[r.id]
      const coa = activeCategories.find((c) => c.id === l?.payCategoryId)?.coaTags?.find((t) => t.id === l?.coaTagId)?.name
      const vendorId = r.vendorId ?? undefined
      return {
        queryKey: ['wht', 'resolve', vendorId ?? null, coa ?? null],
        queryFn: () => whtApi.resolve({ vendorId, coa }),
        enabled: !!coa,
        staleTime: 30_000,
      }
    }),
  })
  const whtOf = (r: RequisitionRow, i: number) => {
    const picked = lines[r.id]?.wht ?? null
    const rate = picked ?? resolved[i]?.data?.rate ?? 0
    return { picked, rate, ...computeWht(Number(r.total), rate) }
  }
  const whtTotal = (rows ?? []).reduce((s, r, i) => s + whtOf(r, i).wht, 0)

  const renderSelects = (v: Line, onChange: (p: Partial<Line>) => void) => {
    const cat = activeCategories.find((c) => c.id === v.payCategoryId)
    const bu = costCenters.find((b) => b.id === v.costCenterId)
    return (
      <>
        <select className={sel} value={v.payCategoryId} onChange={(e) => onChange({ payCategoryId: e.target.value, coaTagId: '' })}>
          <option value="">Category…</option>
          {activeCategories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select className={sel} value={v.coaTagId} disabled={!cat} onChange={(e) => onChange({ coaTagId: e.target.value })}>
          <option value="">COA…</option>
          {(cat?.coaTags ?? []).map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <select className={sel} value={v.costCenterId} onChange={(e) => onChange({ costCenterId: e.target.value, locationId: '' })}>
          <option value="">BU…</option>
          {costCenters.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <select className={sel} value={v.locationId} disabled={!bu} onChange={(e) => onChange({ locationId: e.target.value })}>
          <option value="">BU Head…</option>
          {(bu?.locations ?? [])
            .filter((l) => l.isActive)
            .map((l) => (
              <option key={l.id} value={l.id}>
                {l.isGeneral ? '✦ General (split)' : l.name}
              </option>
            ))}
        </select>
        <input type="month" className={sel} value={v.pnlPeriod} onChange={(e) => onChange({ pnlPeriod: e.target.value })} />
      </>
    )
  }

  return (
    <Modal
      isOpen={!!rows}
      onClose={onClose}
      title="Push to queue"
      description="Accounts assigns the payment category, chart of accounts, BU and P&L period. Every line needs a category and COA."
      className="max-w-5xl"
    >
      <div className="mb-3 grid grid-cols-2 gap-2 rounded-xl border border-gold/30 bg-gold/5 p-2 md:grid-cols-6 md:items-center">
        <div className="col-span-2 text-[11px] font-semibold uppercase tracking-wider text-gold md:col-span-1">Apply to all</div>
        {renderSelects(all, (p) => setAll((a) => ({ ...a, ...p })))}
        <div className="col-span-2 flex flex-wrap items-center justify-end gap-2 md:col-span-6">
          {canApprove && (
            <div className="mr-auto flex flex-wrap items-center gap-1">
              <span className="mr-1 text-[11px] text-text-dim">WHT</span>
              <WhtChips value={all.wht} onPick={(wht) => setAll((a) => ({ ...a, wht }))} />
            </div>
          )}
          <Button size="sm" variant="outline" onClick={applyAll}>
            Apply to all lines
          </Button>
        </div>
      </div>
      <div className="space-y-2">
        {(rows ?? []).map((r, i) => (
          <div key={r.id} className={cn('rounded-xl border p-2', errors[r.id] ? 'border-red/50 bg-red/5' : 'border-border')}>
            <div className="mb-2 flex items-start justify-between gap-2 text-sm">
              <div className="min-w-0">
                <div className="truncate font-medium">{r.description}</div>
                <div className="text-[11px] text-text-dim">
                  {r.vendor?.name ?? r.vendorName} {r.isNewVendor ? '· new vendor (registered on push)' : ''} · {r.reqRef}
                </div>
              </div>
              <span className="font-semibold tabular-nums">{formatNaira(r.total)}</span>
            </div>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
              {lines[r.id] && renderSelects(lines[r.id], (p) => setLine(r.id, p))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1">
              <span className="mr-1 text-[11px] text-text-dim">WHT</span>
              {canApprove && <WhtChips value={whtOf(r, i).picked} onPick={(wht) => setLine(r.id, { wht })} />}
              <span className="ml-auto text-[11px] tabular-nums text-text-muted">
                {whtOf(r, i).wht > 0
                  ? `${formatRatePct(whtOf(r, i).rate)} · WHT ${formatNaira(whtOf(r, i).wht)} · net ${formatNaira(whtOf(r, i).net)}`
                  : 'No WHT'}
              </span>
            </div>
            {errors[r.id] && <div className="mt-1 text-[11px] text-red">{errors[r.id]}</div>}
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-start gap-2 text-[11px] text-text-muted">
        <Info size={12} className="mt-0.5 shrink-0" />
        {canApprove
          ? 'Pick 2% or 5% to withhold tax on a line. With neither picked, the vendor or COA rate applies.'
          : 'WHT follows the vendor or COA rate. An approver can change it from the queue item’s details.'}{' '}
        Items with the same department, vendor and date are bundled together, up to 80 per bundle.
      </div>
      <ModalFooter>
        <span className="mr-auto text-sm">
          Total <span className="font-bold tabular-nums">{formatNaira(total)}</span>
          {whtTotal > 0 && <span className="ml-2 text-xs text-text-muted tabular-nums">WHT {formatNaira(whtTotal)}</span>}
        </span>
        <Button variant="outline" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" disabled={!ready} isLoading={push.isPending} onClick={() => push.mutate()}>
          Push {rows?.length ?? 0} to queue
        </Button>
      </ModalFooter>
    </Modal>
  )
}
