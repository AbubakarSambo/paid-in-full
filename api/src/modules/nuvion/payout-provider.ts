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

/**
 * There is one Nuvion account and its balance is the only limit on what is paid from it, so only
 * one company may be on it at a time. Returns the others that are.
 */
export async function otherNuvionCompanies(db: Pick<Prisma.TransactionClient, 'appConfig'>, workspaceId: string): Promise<string[]> {
  const rows = await db.appConfig.findMany({
    where: { key: PAYOUT_PROVIDER_KEY, workspaceId: { not: workspaceId } },
    select: { value: true, workspace: { select: { name: true } } },
  });
  return rows.filter((r) => r.value === 'nuvion').map((r) => r.workspace.name);
}

export const nuvionTakenMessage = (companies: string[]) =>
  `The Nuvion wallet is also set for ${companies.join(', ')}. Only one company can use it: move the other to Monnify first.`;
