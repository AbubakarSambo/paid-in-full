import { api } from '@/lib/api'
import type {
  LedgerQuery,
  LinkAccountInput,
  PageOf,
  ProvisionAccountInput,
  ReconcileTopupsResult,
  WalletAccountInfo,
  WalletBalance,
  WalletLedgerRow,
  WalletSummary,
  WalletTopupRow,
  PayoutProvider,
  PayoutWallets,
} from '@/types/wallet'

const data = <T,>(p: Promise<{ data: T }>) => p.then((r) => r.data)

/** Every key starts with 'wallet' so invalidating ['wallet'] also refreshes the header pill. */
export const walletKeys = {
  all: ['wallet'] as const,
  summary: ['wallet', 'summary'] as const,
  balance: ['wallet', 'balance'] as const,
  ledger: (q: LedgerQuery) => ['wallet', 'ledger', q] as const,
  topups: (page: number) => ['wallet', 'topups', page] as const,
  providers: ['wallet', 'providers'] as const,
}

/** Set when the company pays from its own wallet: what to call it, and how to add money. Null on the shared one. */
export function ownWallet(provider: PayoutProvider | undefined) {
  if (provider === 'nuvion') return { name: 'Nuvion', account: 'Nuvion naira account' }
  if (provider === 'monnify_own') return { name: 'Monnify', account: 'Monnify wallet account' }
  return null
}

export const fundingNote = (own: { name: string; account: string }) =>
  `To add money, send a bank transfer to your ${own.account}. You can find the account number in ${own.name}. Your balance here updates once ${own.name} receives it.`

export const walletApi = {
  summary: () => data(api.get<WalletSummary>('/wallet')),
  balance: () => data(api.get<WalletBalance>('/wallet/balance')),
  ledger: (q: LedgerQuery) => data(api.get<PageOf<WalletLedgerRow>>('/wallet/ledger', { params: q })),
  topups: (page = 1, limit = 20) => data(api.get<PageOf<WalletTopupRow>>('/wallet/topups', { params: { page, limit } })),
  reconcileTopups: () => data(api.post<ReconcileTopupsResult>('/wallet/topups/reconcile')),

  // Payout wallet switch (super admin)
  providers: () => data(api.get<PayoutWallets>('/wallet/providers')),
  setProvider: (provider: PayoutProvider) => data(api.post<PayoutWallets>('/wallet/provider', { provider })),
  connectNuvion: (apiKey: string, accountId?: string) =>
    data(api.post<PayoutWallets & { warning: string | null }>('/wallet/nuvion-key', { apiKey, ...(accountId && { accountId }) })),
  disconnectNuvion: () => data(api.delete<PayoutWallets>('/wallet/nuvion-key')),
  connectMonnify: (keys: { apiKey: string; secretKey: string; accountNumber: string }) => data(api.post<PayoutWallets>('/wallet/monnify-keys', keys)),
  disconnectMonnify: () => data(api.delete<PayoutWallets>('/wallet/monnify-keys')),

  // Reserved account (admin)
  provision: (body: ProvisionAccountInput) => data(api.post<WalletAccountInfo>('/wallet/account/provision', body)),
  link: (body: LinkAccountInput) => data(api.post<WalletAccountInfo>('/wallet/account/link', body)),
  rename: (accountName?: string) => data(api.patch<WalletAccountInfo>('/wallet/account', accountName ? { accountName } : {})),
  unlink: () => data(api.delete<{ unlinked: boolean }>('/wallet/account')),
}
