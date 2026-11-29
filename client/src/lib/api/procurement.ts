import { api } from '@/lib/api'

export type ApprovalRoleKey = 'accountant' | 'procurement_head' | 'general_manager'
export const APPROVAL_ROLES: Array<{ key: ApprovalRoleKey; label: string }> = [
  { key: 'accountant', label: 'Accountant' },
  { key: 'procurement_head', label: 'Head of Procurement' },
  { key: 'general_manager', label: 'General Manager' },
]

export interface ProcurementOverview {
  mode: 'standard' | 'simple'
  threshold: number
  approvers: Array<{ userId: string; name: string; email: string; roles: Array<{ role: string; isBackup: boolean }> }>
  coverage: Array<{ role: ApprovalRoleKey; label: string; primaries: number; backups: number }>
  myRoles: Array<{ role: string; isBackup: boolean }>
}

export interface ApprovalState {
  round: number
  count: number
  required: number
  complete: boolean
  approvals: Array<{ role: string; label: string; userId: string; name: string; at: string }>
  missingRoles: ApprovalRoleKey[]
  canApproveAs: ApprovalRoleKey[]
}

export type ReceiptStage = 'awaiting_requester' | 'awaiting_second' | 'received'
export interface ReceiptItem {
  requisitionId: string
  reqRef: string | null
  description: string
  vendorName: string | null
  total: number
  requesterId: string
  requesterName: string
  paidAt: string | null
  stage: ReceiptStage
  overdue: boolean
  receipt: {
    kind: string
    receivedQty: number | null
    condition: string | null
    notes: string | null
    firstBy: { id: string; name: string; at: string | null } | null
    secondBy: { id: string; name: string; at: string | null } | null
  } | null
}
export interface ReceiptList {
  items: ReceiptItem[]
  counts: { outstanding: number; overdue: number; received: number; all: number }
  truncated: boolean
  overdueAfterDays: number
}
export type ReceiptFilter = 'pending' | 'overdue' | 'received' | 'all'

export const procurementKeys = {
  overview: ['procurement', 'overview'] as const,
  receipts: (filter: ReceiptFilter) => ['procurement', 'receipts', filter] as const,
  summary: ['procurement', 'receipt-summary'] as const,
}

export const procurementApi = {
  overview: () => api.get<ProcurementOverview>('/procurement/overview').then((r) => r.data),
  setApprover: (userId: string, roles: string[], backupRoles: string[]) =>
    api.put(`/procurement/approvers/${userId}`, { roles, backupRoles }).then((r) => r.data),
  approve: (requisitionId: string, role: string) =>
    api.post(`/procurement/requisitions/${requisitionId}/approve`, { role }).then((r) => r.data),
  receipts: (filter: ReceiptFilter) => api.get<ReceiptList>('/procurement/receipts', { params: { filter } }).then((r) => r.data),
  summary: () => api.get<{ outstandingCount: number; overdueCount: number }>('/procurement/receipts/summary').then((r) => r.data),
  signReceipt: (requisitionId: string, body: { kind?: 'goods' | 'work'; receivedQty?: number; condition?: 'complete' | 'partial' | 'issues'; notes?: string }) =>
    api.post(`/procurement/receipts/${requisitionId}/sign`, body).then((r) => r.data),
}
