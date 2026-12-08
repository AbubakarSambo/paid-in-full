import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiErrorMessage } from '@/lib/api/batches'
import { walletApi, walletKeys } from '@/lib/api/wallet'
import { naira } from '@/components/batches/shared'
import type { PayoutProvider } from '@/types/wallet'

const WALLETS: Array<{ id: PayoutProvider; label: string }> = [
  { id: 'monnify', label: 'Monnify' },
  { id: 'nuvion', label: 'Nuvion' },
]

/** Super admin: choose the wallet this company's payments go out from. */
export default function PayoutWalletSwitch() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: walletKeys.providers, queryFn: walletApi.providers })
  const [busy, setBusy] = useState(false)
  const d = q.data
  if (!d) return null

  const choose = async (provider: PayoutProvider, label: string) => {
    if (provider === d.active || busy) return
    if (!window.confirm(`Send ${d.company}'s payments from the ${label} wallet from now on?`)) return
    setBusy(true)
    try {
      await walletApi.setProvider(provider)
      toast.success(`${d.company}'s payments now go out from ${label}`)
      await qc.invalidateQueries({ queryKey: walletKeys.all })
    } catch (err) {
      toast.error(await apiErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-xl border border-border bg-surface2 p-4">
      <p className="text-sm font-semibold">Payout wallet for {d.company}</p>
      <p className="mb-3 text-xs text-text-dim">Only super admins see this. Payments go out from the selected wallet only.</p>
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Payout wallet">
        {WALLETS.map((w) => {
          const on = d.active === w.id
          const balance = d[w.id].available
          const missing = w.id === 'nuvion' && !d.nuvion.configured
          const taken = w.id === 'nuvion' && d.nuvion.usedBy.length > 0
          return (
            <button
              key={w.id}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={busy || ((missing || taken) && !on)}
              onClick={() => choose(w.id, w.label)}
              className={`rounded-xl border p-3 text-left disabled:opacity-50 ${on ? 'border-gold bg-gold/10' : 'border-border hover:border-gold/50'}`}
            >
              <span className="flex items-center justify-between text-[11px] uppercase tracking-wide text-text-dim">
                {w.label} balance {on && <span className="font-semibold normal-case tracking-normal text-gold">Active</span>}
              </span>
              <span className="mt-1 block font-mono tabular-nums">{missing ? 'Not set up' : balance == null ? 'Unavailable' : naira(balance)}</span>
            </button>
          )
        })}
      </div>
      {d.nuvion.usedBy.length > 0 && (
        <p className="mt-2 text-xs text-orange">
          {d.active === 'nuvion' ? 'Nuvion is also set for' : 'Nuvion is in use by'} {d.nuvion.usedBy.join(', ')}. Only one company can use it.
        </p>
      )}
      {d.nuvion.configured && d.nuvion.reason && <p className="mt-2 text-xs text-orange">{d.nuvion.reason}</p>}
    </div>
  )
}
