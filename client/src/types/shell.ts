/** Identity / tenancy / platform types (SHELL). Mirrors api/src/modules/{auth,users,workspaces,...}. */

export type WorkspaceRoleName = 'VIEWER' | 'REQUESTER' | 'PROCUREMENT' | 'POSTER' | 'APPROVER' | 'PAYER' | 'ADMIN'
export type PlatformRoleName = 'SUPER_ADMIN' | 'CLIENT_SETUP'
export type AccentSkin = 'default' | 'classic'

export interface SessionUser {
  id: string
  email: string
  firstName: string
  lastName: string
  displayName: string
  avatarUrl: string | null
  accentSkin: AccentSkin | string | null
  onboarded: boolean
  isEmailVerified: boolean
  hasPassword: boolean
  hasPin: boolean
  platformRole: PlatformRoleName | null
  isPlatformAdmin: boolean
  role: WorkspaceRoleName | null
  isBiller: boolean
  phone?: string | null
  pinSetAt?: string | null
  googleLinked?: boolean
}

export interface SessionWorkspace {
  id: string
  name: string
  slug: string
  logoUrl: string | null
  logoDarkUrl?: string | null
  status: string
  role: WorkspaceRoleName | null
  isBiller: boolean
  invited?: boolean
  current?: boolean
}

export interface Session {
  accessToken: string
  user: SessionUser
  workspace: SessionWorkspace | null
  workspaces: SessionWorkspace[]
  needsOnboarding: boolean
}

export interface TokenInfo {
  type: 'INVITE' | 'PASSWORD_RESET'
  email?: string
  name: string | null
  needsName: boolean
  workspace: { id: string; name: string; logoUrl: string | null; logoDarkUrl?: string | null } | null
  expiresAt: string
}

export interface WorkspaceSettings {
  requisitionsEnabled: boolean
  businessUnitsRequired: boolean
  sessionTimeoutMinutes: number
  requireReauthForDisbursement: boolean
}

export interface WorkspaceDetail {
  id: string
  name: string
  slug: string
  logoUrl: string | null
  logoDarkUrl?: string | null
  currency: string
  timezone: string
  industry: string | null
  tin: string | null
  status: string
  invoicePrefix?: string
  taxRate?: number | string
  trialEndDate?: string | null
  createdAt: string
  monnifyReservedAccountNumber: string | null
  monnifyReservedAccountName: string | null
  monnifyReservedAccountBank: string | null
  settings: WorkspaceSettings
  options: { currencies: string[]; industries: string[] }
}

export interface Member {
  id: string
  userId: string
  email: string
  firstName: string
  lastName: string
  displayName: string
  avatarUrl: string | null
  role: WorkspaceRoleName
  isBiller: boolean
  status: 'active' | 'invited'
  hasPin: boolean
  invitedAt: string | null
  joinedAt: string | null
}

export interface InviteResult {
  userId: string
  email: string
  role: WorkspaceRoleName
  isBiller: boolean
  status: 'invited'
  emailSent: boolean
  inviteUrl?: string
}

export interface ChecklistStep {
  key: string
  label: string
  done: boolean
  autoDetected: boolean
  manuallyTicked: boolean
  canAutoDetect: boolean
  optional: boolean
}

export interface Checklist {
  steps: ChecklistStep[]
  completed: number
  total: number
  percent: number
  allDone: boolean
  dismissed: boolean
  wizardDone: boolean
}

export interface ActivityItem {
  id: string
  action: string
  title: string
  summary: string
  actorName: string
  isMine: boolean
  createdAt: string
  timeAgo: string
  entityType?: string | null
  entityId?: string | null
}

export interface AuditLogRow {
  id: string
  createdAt: string
  action: string
  actionLabel: string
  target: string | null
  actorEmail: string | null
  actorName: string
  metadata: unknown
}

export type NotificationChannel = 'IN_APP' | 'EMAIL' | 'PUSH'

export interface NotificationPrefs {
  events: Array<{ key: string; label: string }>
  channels: NotificationChannel[]
  matrix: Record<string, Record<NotificationChannel, boolean>>
  push: { subscribed: boolean; subscriptions: number; configured: boolean; vapidPublicKey: string | null }
}

export interface PinStatus {
  hasPin: boolean
  pinSetAt: string | null
  lockedUntil: string | null
  message: string
}

export type SubscriptionAccessState = 'ok' | 'trial_ending' | 'renewal_due' | 'overdue_grace' | 'read_only'

export interface SubscriptionAccess {
  state: SubscriptionAccessState
  readOnly: boolean
  endsAt: string | null
  /** Whole days from today to endsAt (0 = today, negative = passed). */
  daysLeft: number | null
}

export interface ManualPaymentPayload {
  months: number
  amount: number
  paidAt?: string
  method?: 'bank_transfer' | 'cash' | 'pos' | 'other'
  reference?: string
  note?: string
}

export interface PifCardOptions {
  available: boolean
  amount: number | null
  card: { brand: string | null; last4: string | null } | null
  autoRenew: boolean
}

export interface PifSubscription {
  access: SubscriptionAccess
  tier: string | null
  monthlyAmount: number | null
  status: string
  paused: boolean
  nextDueDate: string | null
  paidUntil: string | null
  trialEndDate: string | null
  overdue: boolean
  daysOverdue?: number
  graceEndsAt: string | null
  billingDay: number
  rule: string
  billingAccount: { accountNumber: string; accountName: string | null; bankName: string | null } | null
  payments: Array<{ id: string; amount: number; reference: string | null; paidAt: string }>
}

export interface WalletBalance {
  balance: number
  readyToSend: number
  clearing: number
  [key: string]: unknown
}

export interface WalletAccount {
  accountNumber: string
  accountName: string | null
  bankName: string | null
  accountReference?: string | null
  contractCode?: string | null
}

export interface WalletSummary extends WalletBalance {
  /** The wallet this company's payments go out from. */
  payoutProvider?: import('./wallet').PayoutProvider
  providerBalance?: number | null
  health?: { status: string; label: string; message: string; needed: number }
  inflows24h?: { amount: number; count: number }
  account?: WalletAccount | null
  /** True when the API runs Monnify in mock mode — enables the "Simulate payment" top-up. */
  mockMode?: boolean
}

export interface SheetsStatus {
  configured: boolean
  reason: string | null
  transport: string | null
  status: 'Not synced' | 'Syncing' | 'Synced' | 'Error' | string
  lastSyncedAt: string | null
  lastError: string | null
  lastMessage: string | null
  unsyncedBatches: number
  mockMode?: boolean
}

// ── Super admin ──
export type WorkspaceStatusName = 'LEAD' | 'TRIAL' | 'ACTIVE' | 'DEAD' | 'PAUSED' | 'SUSPENDED'

export interface SuperAdminKpis {
  totalClients: number
  activeClients: number
  trialClients: number
  pausedClients: number
  monthlyRecurring?: number
}

export interface ClientRow {
  id: string
  name: string
  slug: string
  logoUrl: string | null
  logoDarkUrl?: string | null
  status: WorkspaceStatusName
  tier: string | null
  billingDay: number | null
  paidUntil: string | null
  nextDueDate: string | null
  overdue: boolean
  graceEndsAt: string | null
  trialEndDate: string | null
  notes: string | null
  members: number
  batches: number
  lastActivityAt: string | null
  createdAt: string
  monthlyAmount?: number | null
  totalDisbursed?: number
  admins?: Array<{ id: string; email: string; name: string; status: string }>
}

export interface ManageClientPayload {
  status?: WorkspaceStatusName
  monthlyAmount?: number | null
  paidUntil?: string | null
  extendPaidUntil?: '30d' | '90d' | '1y'
  trialEndDate?: string | null
  tier?: string | null
  billingDay?: number | null
  nextDueDate?: string | null
  notes?: string | null
}

export interface PlatformTeamMember {
  id: string
  email: string
  name: string
  platformRole: PlatformRoleName
  createdAt: string
}

export interface AutoDebitOverview {
  summary: {
    subscriptions: number
    activeMandates: number
    pendingMandates: number
    settledCharges: number
    gross: number
    fees: number
    net: number
  }
  subscriptions: Array<{
    id: string
    workspace: { id: string; name: string }
    customer: { id: string; name: string } | null
    planName: string
    amount: number | null
    interval: string
    status: string
    nextRunAt: string | null
    lastChargedAt: string | null
    mandateType: string | null
    mandateReference: string | null
    cardLast4: string | null
    authorisedAt: string | null
  }>
  mandates: AutoDebitOverview['subscriptions']
  settlements: Array<{
    id: string
    reference: string
    workspace: { id: string; name: string }
    customer: { id: string; name: string } | null
    planName: string
    gross: number | null
    fee: number | null
    net: number | null
    settledAt: string
  }>
}

// ─── Platform insights (SUPER_ADMIN) ───────────────────────────────────────

export interface InsightMetric {
  value: number
  previous: number
  /** null when the previous period was 0 and this one is not. */
  changePct: number | null
}

export interface PlatformInsights {
  range: { days: number; from: string; to: string; timezone: string }
  headline: {
    payoutVolume: InsightMetric
    payoutCount: InsightMetric
    whtRemitted: InsightMetric
    topupVolume: InsightMetric
    topupCount: InsightMetric
    activeWorkspaces: InsightMetric
    activeUsers: InsightMetric
    failureRatePct: InsightMetric
    newWorkspaces: InsightMetric
    newUsers: InsightMetric
    newVendors: InsightMetric
  }
  series: Array<{ day: string; payoutVolume: number; payoutCount: number; failed: number; topupVolume: number; topupCount: number; activeUsers: number }>
  hours: Array<{ hour: number; payoutCount: number; payoutVolume: number }>
  weekdays: Array<{ day: string; payoutCount: number; payoutVolume: number; actions: number; activeUsers: number }>
  workspaces: Array<{
    id: string
    name: string
    status: string
    planTier: string
    createdAt: string
    members: number
    activeUsers: number
    activeDays: number
    payoutVolume: number
    payoutCount: number
    sharePct: number
    topupVolume: number
    failureRatePct: number
    balance: number
    lastActivityAt: string | null
  }>
  funnel: { created: number; approved: number; paid: number; cancelled: number; avgHoursToApprove: number | null; avgHoursToPay: number | null }
  plans: { byStatus: Array<{ key: string; count: number }>; byPlanTier: Array<{ key: string; count: number }> }
  health: {
    stuckMinutes: number
    stuckPayouts: Array<{ id: string; reference: string; amount: number; status: string; createdAt: string; workspace: string }>
    unconfirmedFailures30d: number
    recentFailures: Array<{ id: string; reference: string; amount: number; status: string; reason: string | null; payee: string | null; at: string; workspace: string }>
    ledgerTotal: number
    pendingLedgerEntries: number
    negativeWallets: number
    stuckTopups: number
    clientErrors24h: number
    dormantDays: number
    dormantWorkspaces: Array<{ id: string; name: string; lastActivityAt: string | null }>
  }
  generatedAt: string
}

/** Money-free usage for support staff (CLIENT_SETUP). */
export interface PlatformUsage {
  range: { days: number; from: string; to: string; timezone: string }
  weekdays: Array<{ day: string; payoutCount: number; actions: number; activeUsers: number }>
  workspaces: Array<{
    id: string
    name: string
    status: string
    planTier: string
    createdAt: string
    members: number
    activeUsers: number
    activeDays: number
    paymentCount: number
    failedCount: number
    lastActivityAt: string | null
    lastPaymentAt: string | null
    daysSinceActivity: number | null
    daysSincePayment: number | null
  }>
  generatedAt: string
}
