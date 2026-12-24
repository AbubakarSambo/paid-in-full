import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { apiError, pifBillingApi } from '@/lib/api/shell'
import { naira } from '@/components/layout/shellStore'

const CARD_KEY = ['billing', 'pif', 'card']

/** Paying the Paid In Full fee online through Paystack. Renders nothing until card payment is set up. */
export default function SubscriptionCard({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient()
  const ref = useRef<HTMLDivElement>(null)
  const [params, setParams] = useSearchParams()
  const [autoRenew, setAutoRenew] = useState(false)
  const { data: options } = useQuery({ queryKey: CARD_KEY, queryFn: pifBillingApi.card, retry: false })

  const checkout = useMutation({
    mutationFn: () => pifBillingApi.checkout(autoRenew),
    onSuccess: (r) => window.location.assign(r.paymentUrl),
    onError: (e) => toast.error(apiError(e).message),
  })
  const change = useMutation({
    mutationFn: (action: 'on' | 'off' | 'remove') => (action === 'remove' ? pifBillingApi.removeCard() : pifBillingApi.setAutoRenew(action === 'on')),
    onSuccess: (o) => qc.setQueryData(CARD_KEY, o),
    onError: (e) => toast.error(apiError(e).message),
  })

  // Back from Paystack: confirm the payment rather than waiting for the webhook.
  const returned = params.get('pif_payment') ? params.get('reference') : null
  const checked = useRef<string | null>(null)
  useEffect(() => {
    if (!returned || checked.current === returned) return
    checked.current = returned
    pifBillingApi
      .verify(returned)
      .then((r) => (r.paid ? toast.success('Payment received. Thank you.') : toast.message('Payment not confirmed yet. It will appear here once it is.')))
      .catch((e) => toast.error(apiError(e).message))
      .finally(() => {
        qc.invalidateQueries({ queryKey: ['billing', 'pif'] })
        setParams({}, { replace: true })
      })
  }, [returned, qc, setParams])

  useEffect(() => {
    if (returned && options) ref.current?.scrollIntoView({ block: 'center' })
  }, [returned, options])

  if (!options || (!options.available && !options.card)) return null

  return (
    <div ref={ref} className="rounded-xl border border-border p-4">
      <p className="text-sm font-bold text-foreground">Pay online</p>

      {options.card && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-text-dim">
            Saved card {options.card.brand} •••• {options.card.last4}. {options.autoRenew ? 'Charged automatically when payment is due.' : 'Automatic renewal is off.'}
          </p>
          {isAdmin && (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => change.mutate(options.autoRenew ? 'off' : 'on')}>
                {options.autoRenew ? 'Turn off renewal' : 'Turn on renewal'}
              </Button>
              <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => change.mutate('remove')}>
                Remove card
              </Button>
            </div>
          )}
        </div>
      )}

      {options.available && options.amount !== null &&
        (isAdmin ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button size="sm" isLoading={checkout.isPending} onClick={() => checkout.mutate()}>
              Pay {naira(options.amount)} for one month
            </Button>
            <label className="flex items-center gap-2 text-sm text-text-dim">
              <input type="checkbox" checked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)} />
              Save my card and charge it each month
            </label>
            <p className="w-full text-xs text-text-dim">Card or bank transfer, processed by Paystack. Automatic renewal needs a card.</p>
          </div>
        ) : (
          <p className="mt-1 text-sm text-text-dim">An admin can pay from here.</p>
        ))}
    </div>
  )
}
