import { Prisma } from '@prisma/client';

export const PAYOUT_PROVIDERS = ['monnify', 'nuvion'] as const;
export type PayoutProvider = (typeof PAYOUT_PROVIDERS)[number];

/** Deliberately not in the editable app-config keys: only a super admin may move a company's money. */
export const PAYOUT_PROVIDER_KEY = 'payment_provider';

export const providerLabel = (p: string | null | undefined) => (p === 'nuvion' ? 'Nuvion' : 'Monnify');

export async function payoutProviderOf(db: Pick<Prisma.TransactionClient, 'appConfig'>, workspaceId: string): Promise<PayoutProvider> {
  const row = await db.appConfig.findUnique({ where: { workspaceId_key: { workspaceId, key: PAYOUT_PROVIDER_KEY } } });
  return row?.value === 'nuvion' ? 'nuvion' : 'monnify';
}
