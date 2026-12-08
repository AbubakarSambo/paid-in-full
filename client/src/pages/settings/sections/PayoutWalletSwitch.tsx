import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiErrorMessage } from '@/lib/api/batches'
import { walletApi, walletKeys } from '@/lib/api/wallet'
import { naira } from '@/components/batches/shared'
import type { PayoutProvider, PayoutWallets } from '@/types/wallet'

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
          This Nuvion account is used by {d.nuvion.usedBy.join(', ')}. Add {d.company}'s own API key below.
        </p>
      )}
      {d.nuvion.configured && d.nuvion.reason && <p className="mt-2 text-xs text-orange">{d.nuvion.reason}</p>}
      <NuvionKey wallets={d} />
    </div>
  )
}

const UPDATES = {
  on: 'Payment updates are on.',
  paused: 'Nuvion has paused payment updates. Save the key again to turn them back on.',
  off: 'Payment updates are off. Save the key to turn them on.',
}

function NuvionKey({ wallets: d }: { wallets: PayoutWallets }) {
  const qc = useQueryClient()
  const [apiKey, setApiKey] = useState('')
  const [accountId, setAccountId] = useState('')
  const [busy, setBusy] = useState(false)

  const run = async (action: () => Promise<PayoutWallets & { warning?: string | null }>, done: string) => {
    setBusy(true)
    try {
      const { warning } = await action()
      if (warning) toast.warning(warning)
      else toast.success(done)
      setApiKey('')
      setAccountId('')
      await qc.invalidateQueries({ queryKey: walletKeys.all })
    } catch (err) {
      toast.error(await apiErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const input = 'w-full rounded-lg border border-border bg-transparent px-3 py-2 text-sm'

  return (
    <form
      className="mt-4 space-y-2 border-t border-border pt-3"
      onSubmit={(e) => {
        e.preventDefault()
        void run(() => walletApi.connectNuvion(apiKey.trim(), accountId.trim()), `Nuvion key saved for ${d.company}`)
      }}
    >
      <p className="text-sm font-semibold">Nuvion API key for {d.company}</p>
      <p className={`text-xs ${d.nuvion.ownKey && d.nuvion.updates === 'on' ? 'text-text-dim' : 'text-orange'}`}>
        {d.nuvion.ownKey
          ? `Own key saved (account …${d.nuvion.accountEnding}). ${UPDATES[d.nuvion.updates]}`
          : 'No key of its own, so payment updates are off.'}
      </p>
      <input
        type="password"
        autoComplete="off"
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
        placeholder={d.nuvion.ownKey ? 'Replace the key' : 'Paste the API key'}
        aria-label="Nuvion API key"
        className={input}
      />
      <input
        value={accountId}
        onChange={(e) => setAccountId(e.target.value)}
        placeholder="Account ID (only if there is more than one naira account)"
        aria-label="Nuvion account ID"
        className={input}
      />
      <div className="flex gap-3">
        <button type="submit" disabled={busy || apiKey.trim().length < 8} className="rounded-lg border border-gold px-3 py-1.5 text-sm text-gold disabled:opacity-50">
          Save key
        </button>
        {d.nuvion.ownKey && (
          <button
            type="button"
            disabled={busy}
            onClick={() => window.confirm(`Remove ${d.company}'s Nuvion key?`) && void run(() => walletApi.disconnectNuvion(), 'Nuvion key removed')}
            className="text-sm text-text-dim underline disabled:opacity-50"
          >
            Remove key
          </button>
        )}
      </div>
    </form>
  )
}
