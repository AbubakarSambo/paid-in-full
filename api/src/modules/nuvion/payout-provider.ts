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
 * A Nuvion account's balance is the only limit on what is paid from it, so no two companies may pay
 * from the same one. Companies with their own key have their own account; the server key's account
 * serves one company only. Returns the other companies using the account this one would use.
 */
export async function otherNuvionCompanies(
  db: Pick<Prisma.TransactionClient, 'appConfig' | 'nuvionConnection'>,
  workspaceId: string,
  sharedAccountId: string | null,
): Promise<string[]> {
  const connections = await db.nuvionConnection.findMany({ select: { workspaceId: true, accountId: true, workspace: { select: { name: true } } } });
  const own = connections.find((c) => c.workspaceId === workspaceId);
  const account = own?.accountId ?? sharedAccountId;
  const names = connections.filter((c) => c.workspaceId !== workspaceId && c.accountId === account).map((c) => c.workspace.name);

  if (!own || own.accountId === sharedAccountId) {
    const rows = await db.appConfig.findMany({
      where: { key: PAYOUT_PROVIDER_KEY, workspaceId: { not: workspaceId } },
      select: { value: true, workspaceId: true, workspace: { select: { name: true } } },
    });
    const keyed = new Set(connections.map((c) => c.workspaceId));
    names.push(...rows.filter((r) => r.value === 'nuvion' && !keyed.has(r.workspaceId)).map((r) => r.workspace.name));
  }
  return names;
}

export const nuvionTakenMessage = (companies: string[]) =>
  `This Nuvion account is also used by ${companies.join(', ')}. Each company needs its own Nuvion API key.`;
