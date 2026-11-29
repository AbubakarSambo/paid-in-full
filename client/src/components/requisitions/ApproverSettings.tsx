import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/dialog'
import { apiErrorMessage } from '@/lib/api/queue'
import { APPROVAL_ROLES, procurementApi, procurementKeys, type ApprovalRoleKey } from '@/lib/api/procurement'
import { formatNaira } from '@/lib/money'
import { ModalFooter } from '@/components/queue/common'

/** Admin: who holds each procurement approval responsibility, and who is the backup. Hidden in Simple mode. */
export function ApproverSettings({ members }: { members: Array<{ userId: string; name: string }> }) {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: procurementKeys.overview, queryFn: procurementApi.overview })
  const [editing, setEditing] = useState<{ userId: string; name: string } | null>(null)
  if (!data || data.mode !== 'standard') return null
  return (
    <section className="rounded-2xl border border-border bg-card p-4">
      <h2 className="text-sm font-bold">Procurement approvals</h2>
      <p className="mt-1 text-xs text-text-dim">
        Any two different responsibilities approve a request up to {formatNaira(data.threshold)}; above that all three must. The requester can never approve their own request. A backup can approve only when the requester holds the same responsibility.
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        {data.coverage.map((c) => (
          <div key={c.role} className="rounded-xl border border-border bg-surface2/50 p-3 text-sm">
            <div className="font-semibold">{c.label}</div>
            <div className="text-xs text-text-dim">
              {c.primaries} primary · {c.backups} backup
            </div>
            {(c.primaries === 0 || c.backups === 0) && (
              <div className="mt-1 flex items-center gap-1 text-[11px] text-orange">
                <AlertTriangle size={12} /> {c.primaries === 0 ? 'Nobody assigned: requests will get stuck' : 'No backup assigned'}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="mt-3 divide-y divide-border rounded-xl border border-border">
        {members.map((m) => {
          const a = data.approvers.find((x) => x.userId === m.userId)
          return (
            <div key={m.userId} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{m.name}</span>
              <span className="text-xs text-text-dim">
                {a ? a.roles.map((r) => `${APPROVAL_ROLES.find((x) => x.key === r.role)?.label ?? r.role}${r.isBackup ? ' (backup)' : ''}`).join(', ') : 'No responsibilities'}
              </span>
              <Button size="sm" variant="outline" onClick={() => setEditing(m)}>
                Edit
              </Button>
            </div>
          )
        })}
      </div>
      {editing && (
        <EditDialog
          member={editing}
          current={data.approvers.find((x) => x.userId === editing.userId)?.roles ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            qc.invalidateQueries({ queryKey: procurementKeys.overview })
          }}
        />
      )}
    </section>
  )
}

function EditDialog({ member, current, onClose, onSaved }: { member: { userId: string; name: string }; current: Array<{ role: string; isBackup: boolean }>; onClose: () => void; onSaved: () => void }) {
  const [roles, setRoles] = useState<Record<string, 'off' | 'primary' | 'backup'>>(() =>
    Object.fromEntries(APPROVAL_ROLES.map((r) => [r.key, current.find((c) => c.role === r.key) ? (current.find((c) => c.role === r.key)!.isBackup ? 'backup' : 'primary') : 'off'])),
  )
  const save = useMutation({
    mutationFn: () => {
      const on = (Object.keys(roles) as ApprovalRoleKey[]).filter((k) => roles[k] !== 'off')
      return procurementApi.setApprover(member.userId, on, on.filter((k) => roles[k] === 'backup'))
    },
    onSuccess: () => {
      toast.success('Responsibilities saved')
      onSaved()
    },
    onError: (e) => toast.error(apiErrorMessage(e)),
  })
  return (
    <Modal isOpen onClose={onClose} title={`Approval responsibilities: ${member.name}`} className="max-w-md">
      <div className="space-y-3">
        {APPROVAL_ROLES.map((r) => (
          <div key={r.key} className="flex items-center justify-between gap-3 text-sm">
            <span>{r.label}</span>
            <select
              className="h-9 rounded-lg border border-input bg-card px-2 text-sm"
              value={roles[r.key]}
              onChange={(e) => setRoles((s) => ({ ...s, [r.key]: e.target.value as 'off' | 'primary' | 'backup' }))}
            >
              <option value="off">Not assigned</option>
              <option value="primary">Primary</option>
              <option value="backup">Backup</option>
            </select>
          </div>
        ))}
      </div>
      <ModalFooter>
        <Button variant="outline" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" isLoading={save.isPending} onClick={() => save.mutate()}>
          Save
        </Button>
      </ModalFooter>
    </Modal>
  )
}
