import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ClipboardCheck } from 'lucide-react'
import { Modal } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Select } from '@/components/ui/select'
import { formatNaira } from '@/lib/money'
import { formatDate, cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/authStore'
import { usePermissions } from '@/lib/permissions'
import { apiErrorMessage } from '@/lib/api/queue'
import { procurementApi, procurementKeys, type ReceiptFilter, type ReceiptItem, type ReceiptStage } from '@/lib/api/procurement'
import { Chip, Field, ModalFooter } from '@/components/queue/common'

const STAGE: Record<ReceiptStage, string> = {
  awaiting_requester: 'Awaiting requester',
  awaiting_second: 'Awaiting 2nd signature',
  received: 'Received',
}

/** Goods received / work completion notes: the requester signs first, then one other person confirms. */
export function ReceiptsPanel() {
  const [filter, setFilter] = useState<ReceiptFilter>('pending')
  const [open, setOpen] = useState<ReceiptItem | null>(null)
  const { data, isLoading, isError, error } = useQuery({ queryKey: procurementKeys.receipts(filter), queryFn: () => procurementApi.receipts(filter) })
  const items = data?.items ?? []
  const c = data?.counts
  const tabs: Array<{ key: ReceiptFilter; label: string; n?: number }> = [
    { key: 'pending', label: 'Outstanding', n: c?.outstanding },
    { key: 'overdue', label: 'Overdue', n: c?.overdue },
    { key: 'received', label: 'Received', n: c?.received },
    { key: 'all', label: 'All', n: c?.all },
  ]
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm text-text-dim">
          The requester signs first, then one other person confirms. A signature pending {data?.overdueAfterDays ?? 7}+ days after payment blocks the requester from raising new requests (payments before 20/11/2026 are listed but never block).
        </p>
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setFilter(t.key)}
            className={cn(
              'inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold uppercase tracking-wider',
              filter === t.key ? 'border-gold bg-gold/15 text-gold' : 'border-border text-text-dim hover:border-gold/40',
            )}
          >
            {t.label}
            <span className="tabular-nums opacity-70">{t.n ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="divide-y divide-border rounded-2xl border border-border bg-card">
        {isLoading && <div className="px-3 py-10 text-center text-sm text-text-dim">Loading…</div>}
        {isError && <div className="px-3 py-10 text-center text-sm text-red">{apiErrorMessage(error, 'Could not load receipts')}</div>}
        {!isLoading && !isError && items.length === 0 && <div className="px-3 py-10 text-center text-sm text-text-dim">Nothing waiting to be received.</div>}
        {items.map((r) => (
          <button key={r.requisitionId} onClick={() => setOpen(r)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-3 text-left hover:bg-surface2/60">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{r.description}</div>
              <div className="text-xs text-text-dim">
                {r.vendorName ?? '—'} · {r.requesterName}
                {r.paidAt ? ` · paid ${formatDate(r.paidAt)}` : ' · not paid yet'}
                {r.receipt?.firstBy && ` · signed by ${r.receipt.firstBy.name}`}
              </div>
            </div>
            <span className="text-sm tabular-nums">{formatNaira(r.total)}</span>
            <Chip tone={r.overdue ? 'red' : r.stage === 'received' ? 'green' : 'gold'}>
              {r.overdue ? 'Overdue · ' : ''}
              {STAGE[r.stage]}
            </Chip>
          </button>
        ))}
      </div>
      {data?.truncated && <p className="text-xs text-text-dim">Showing the most recent {items.length}. Use a filter to narrow the list.</p>}
      <ReceiptModal item={open} onClose={() => setOpen(null)} />
    </div>
  )
}

function ReceiptModal({ item, onClose }: { item: ReceiptItem | null; onClose: () => void }) {
  const qc = useQueryClient()
  const userId = useAuthStore((s) => s.user?.id)
  const { isAdmin } = usePermissions()
  const [kind, setKind] = useState<'goods' | 'work'>('goods')
  const [qty, setQty] = useState('')
  const [condition, setCondition] = useState<'complete' | 'partial' | 'issues'>('complete')
  const [notes, setNotes] = useState('')

  const sign = useMutation({
    mutationFn: () =>
      procurementApi.signReceipt(item!.requisitionId, {
        kind: item!.receipt?.kind === 'work' ? 'work' : kind,
        receivedQty: qty.trim() ? Number(qty) : undefined,
        condition,
        notes: notes.trim() || undefined,
      }),
    onSuccess: () => {
      toast.success('Receipt signed')
      qc.invalidateQueries({ queryKey: ['procurement'] })
      setNotes('')
      onClose()
    },
    onError: (e) => toast.error(apiErrorMessage(e)),
  })

  if (!item) return null
  const g = item.receipt
  const second = item.stage === 'awaiting_second'
  const canSign = item.stage === 'awaiting_requester' ? item.requesterId === userId || isAdmin : item.stage === 'awaiting_second' && g?.firstBy?.id !== userId
  return (
    <Modal isOpen onClose={onClose} title="Goods / work receipt" className="max-w-lg">
      <div className="space-y-3">
        <div>
          <div className="text-sm font-medium">{item.description}</div>
          <div className="text-xs text-text-dim">
            {item.vendorName ?? '—'} · {formatNaira(item.total)} · requested by {item.requesterName}
            {item.paidAt ? ` · paid ${formatDate(item.paidAt)}` : ''}
          </div>
        </div>
        {g?.firstBy && (
          <div className="rounded-xl border border-border bg-surface2/50 p-3 text-sm">
            <div>
              Signed by <b>{g.firstBy.name}</b> {g.firstBy.at ? `on ${formatDate(g.firstBy.at)}` : ''}: {g.kind}, {g.condition}
              {g.receivedQty != null ? `, quantity ${g.receivedQty}` : ''}
            </div>
            {g.notes && <div className="mt-1 text-text-dim">{g.notes}</div>}
            {g.secondBy && (
              <div className="mt-1">
                Confirmed by <b>{g.secondBy.name}</b> {g.secondBy.at ? `on ${formatDate(g.secondBy.at)}` : ''}
              </div>
            )}
          </div>
        )}
        {item.stage !== 'received' && canSign && (
          <>
            {!second && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="What was received">
                  <Select value={kind} onChange={(e) => setKind(e.target.value as 'goods' | 'work')}>
                    <option value="goods">Goods</option>
                    <option value="work">Work / service</option>
                  </Select>
                </Field>
                <Field label="Quantity">
                  <Input type="number" value={qty} onChange={(e) => setQty(e.target.value)} />
                </Field>
                <Field label="Condition" className="col-span-2">
                  <Select value={condition} onChange={(e) => setCondition(e.target.value as typeof condition)}>
                    <option value="complete">Complete</option>
                    <option value="partial">Partial</option>
                    <option value="issues">Has issues</option>
                  </Select>
                </Field>
              </div>
            )}
            <Field label={second ? 'Note (optional)' : 'Notes'}>
              <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </>
        )}
        {item.stage !== 'received' && !canSign && (
          <p className="text-sm text-text-dim">
            {item.stage === 'awaiting_requester' ? 'Waiting for the requester to sign first.' : 'Waiting for a second person (not the first signer) to confirm.'}
          </p>
        )}
      </div>
      <ModalFooter>
        <Button variant="outline" size="sm" onClick={onClose}>
          Close
        </Button>
        {item.stage !== 'received' && canSign && (
          <Button size="sm" isLoading={sign.isPending} onClick={() => sign.mutate()}>
            <ClipboardCheck size={14} /> {second ? 'Confirm receipt' : 'Sign as requester'}
          </Button>
        )}
      </ModalFooter>
    </Modal>
  )
}
