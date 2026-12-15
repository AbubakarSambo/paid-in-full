import { useEffect, useState } from 'react'
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Info } from 'lucide-react'
import { Modal } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { formatNaira } from '@/lib/money'
import { whtApi } from '@/lib/api/spend'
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
}

const WHT_PICKS = [
  { label: 'No WHT', rate: 0 },
  { label: '2% · goods', rate: 0.02 },
  { label: '5% · professional', rate: 0.05 },
]

/** Requisitions that end up in one queue bundle: same department, vendor and date. */
const groupKey = (r: RequisitionRow) =>
  [(r.department?.name ?? r.departmentName ?? '').trim().toLowerCase(), r.vendorId ?? (r.vendorName ?? '').trim().toLowerCase(), String(r.date).slice(0, 10)].join('|')

const pct = (rate: number) => `${Math.round(rate * 10000) / 100}%`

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
  const [lines, setLines] = useState<Record<string, Line>>({})
  const [all, setAll] = useState<Line>({ payCategoryId: '', coaTagId: '', costCenterId: '', locationId: '', pnlPeriod: monthISO() })
  /** WHT picked by hand per bundle (group key → rate); absent = the vendor / COA rate when every line agrees. */
  const [whtPick, setWhtPick] = useState<Record<string, number>>({})
  const [allWht, setAllWht] = useState<number | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!rows) return
    setErrors({})
    setWhtPick({})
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
          },
        ]),
      ),
    )
  }, [rows])

  const setLine = (id: string, patch: Partial<Line>) => setLines((ls) => ({ ...ls, [id]: { ...ls[id], ...patch } }))
  const applyAll = () => {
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
          },
        ]),
      ),
    )
    if (allWht !== null) setWhtPick(Object.fromEntries(groups.map((g) => [g.key, allWht])))
  }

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
            whtRateOverride: whtPick[groupKey(r)],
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

  const total = (rows ?? []).reduce((s, r) => s + Number(r.total), 0)

  const coaName = (l?: Line) => activeCategories.find((c) => c.id === l?.payCategoryId)?.coaTags?.find((t) => t.id === l?.coaTagId)?.name

  // Footer total: the same lookups (and cache keys) as each line's WhtPanel.
  const resolved = useQueries({
    queries: (rows ?? []).map((r) => {
      const l = lines[r.id]
      const coa = coaName(l)
      const vendorId = r.vendorId ?? undefined
      return {
        queryKey: ['wht', 'resolve', vendorId ?? null, coa ?? null],
        queryFn: () => whtApi.resolve({ vendorId, coa }),
        staleTime: 30_000,
      }
    }),
  })

  // One WHT treatment per bundle: the poster's pick, else the rate every line resolves to (undefined when they differ).
  const groups = (() => {
    const byKey = new Map<string, { key: string; rows: RequisitionRow[]; idx: number[] }>()
    ;(rows ?? []).forEach((r, i) => {
      const key = groupKey(r)
      const g = byKey.get(key) ?? { key, rows: [], idx: [] }
      g.rows.push(r)
      g.idx.push(i)
      byKey.set(key, g)
    })
    return [...byKey.values()]
  })()
  const groupWht = (g: { key: string; idx: number[] }) => {
    if (whtPick[g.key] !== undefined) return { rate: whtPick[g.key], label: 'Selected by you' }
    const res = g.idx.map((i) => resolved[i]?.data)
    if (res.some((x) => !x)) return { rate: undefined, label: 'Checking vendor rate…' }
    const rates = new Set(res.map((x) => x!.rate))
    if (rates.size > 1) return { rate: undefined, label: 'Lines resolve to different rates' }
    return { rate: res[0]!.rate, label: res[0]!.label }
  }
  const ready =
    (rows ?? []).every((r) => lines[r.id]?.payCategoryId && lines[r.id]?.coaTagId) && groups.every((g) => groupWht(g).rate !== undefined)
  const whtTotal = groups.reduce((sum, g) => sum + g.rows.reduce((s, r) => s + computeWht(Number(r.total), groupWht(g).rate ?? 0).wht, 0), 0)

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
          <div className="mr-auto flex flex-wrap items-center gap-1">
            <span className="mr-1 text-[11px] text-text-dim">WHT per bundle</span>
            <WhtChips value={allWht} onPick={setAllWht} />
          </div>
          <Button size="sm" variant="outline" onClick={applyAll}>
            Apply to all lines
          </Button>
        </div>
      </div>
      <div className="space-y-3">
        {groups.map((g) => {
          const w = groupWht(g)
          const gTotal = g.rows.reduce((sum, r) => sum + Number(r.total), 0)
          const first = g.rows[0]
          return (
            <div key={g.key} className="rounded-xl border border-border bg-card/40 p-2">
              <div className="mb-2 flex flex-wrap items-center gap-2 border-b border-border pb-2">
                <div className="mr-auto min-w-0 text-sm">
                  <div className="truncate font-semibold">
                    {first.vendor?.name ?? first.vendorName} · {first.department?.name ?? first.departmentName ?? 'No department'} · {String(first.date).slice(0, 10)}
                  </div>
                  <div className="text-[11px] text-text-dim">
                    {g.rows.length} item{g.rows.length === 1 ? '' : 's'} · {formatNaira(gTotal)}
                    {w.rate !== undefined && w.rate > 0 && ` · WHT ${formatNaira(computeWht(gTotal, w.rate).wht)}`}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <span className="mr-1 text-[11px] text-text-dim">WHT</span>
                  <WhtChips value={whtPick[g.key] ?? null} onPick={(rate) => setWhtPick((p) => { const n = { ...p }; if (rate === null) delete n[g.key]; else n[g.key] = rate; return n })} />
                </div>
                <div className={cn('w-full text-[11px]', w.rate === undefined ? 'text-red' : 'text-text-muted')}>
                  {w.rate === undefined ? `${w.label} — choose No WHT, 2% or 5% for this bundle.` : `${pct(w.rate)} on the whole bundle · ${w.label}`}
                </div>
              </div>
              <div className="space-y-2">
                {g.rows.map((r) => (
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
                    {errors[r.id] && <div className="mt-1 text-[11px] text-red">{errors[r.id]}</div>}
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>
      <div className="mt-3 flex items-start gap-2 text-[11px] text-text-muted">
        <Info size={12} className="mt-0.5 shrink-0" />
        WHT is set once per bundle and applies to every item in it. Until you pick, the vendor or COA rate is used. Items with the same department,
        vendor, date and WHT rate are bundled together, up to 80 per bundle.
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
