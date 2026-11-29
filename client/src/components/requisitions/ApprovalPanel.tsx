import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CheckCircle2, Circle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { requisitionKeys } from '@/lib/api/requisitions'
import { apiErrorMessage } from '@/lib/api/queue'
import { APPROVAL_ROLES, procurementApi, type ApprovalState } from '@/lib/api/procurement'
import { formatDate } from '@/lib/utils'
import { cn } from '@/lib/utils'

/** Standard procurement: who has approved, who is still needed, and the buttons for the roles you can act on. */
export function ApprovalPanel({ requisitionId, approval, status }: { requisitionId: string; approval: ApprovalState; status: string }) {
  const qc = useQueryClient()
  const approve = useMutation({
    mutationFn: (role: string) => procurementApi.approve(requisitionId, role),
    onSuccess: (res: { complete?: boolean }) => {
      toast.success(res?.complete ? 'Approved: all required approvals are in' : 'Approval recorded')
      qc.invalidateQueries({ queryKey: requisitionKeys.all })
    },
    onError: (e) => toast.error(apiErrorMessage(e)),
  })
  const open = status === 'SUBMITTED' || status === 'PROCUREMENT_CLEARED'
  const done = new Map(approval.approvals.map((a) => [a.role, a]))
  return (
    <div className="rounded-xl border border-border bg-surface2/50 p-3">
      <div className="mb-2 flex items-center justify-between">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">Approvals</div>
        <div className={cn('text-xs font-semibold tabular-nums', approval.complete ? 'text-green' : 'text-text-dim')}>
          {approval.count} of {approval.required} {approval.complete ? '· complete' : ''}
        </div>
      </div>
      <ul className="space-y-1.5">
        {APPROVAL_ROLES.map((r) => {
          const a = done.get(r.key)
          const needed = approval.required === 3 || approval.count < approval.required
          const canAct = open && approval.canApproveAs.includes(r.key)
          return (
            <li key={r.key} className="flex items-center gap-2 text-sm">
              {a ? <CheckCircle2 size={15} className="shrink-0 text-green" /> : <Circle size={15} className="shrink-0 text-text-muted" />}
              <span className={cn('w-40 shrink-0', !a && !needed && 'text-text-muted')}>{r.label}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-text-dim">
                {a ? `${a.name} · ${formatDate(a.at)}` : approval.required === 2 ? 'optional: any 2 of 3' : 'needed'}
              </span>
              {canAct && (
                <Button size="sm" isLoading={approve.isPending && approve.variables === r.key} disabled={approve.isPending} onClick={() => approve.mutate(r.key)}>
                  Approve as {r.label}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      <p className="mt-2 text-[11px] text-text-muted">
        {approval.required === 3 ? 'Above the approval limit: all three responsibilities must approve.' : 'Any two different responsibilities must approve.'} Approvals restart if the request is returned and resubmitted.
      </p>
    </div>
  )
}
