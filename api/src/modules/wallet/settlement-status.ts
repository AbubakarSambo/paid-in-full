/**
 * Reads Monnify's settlement-detail response body. A collection counts as settled only when every
 * beneficiary reports it; anything unrecognised is reported as such and never as settled.
 */
const SETTLED = ['SUCCESS', 'SUCCESSFUL', 'COMPLETED', 'SETTLED'];

export function readSettlement(body: unknown): { settled: boolean; status: string } {
  const list = (body as { beneficiaries?: unknown })?.beneficiaries;
  if (!Array.isArray(list) || !list.length) return { settled: false, status: 'UNKNOWN' };
  const statuses = list.map((b) => String((b as { settlementStatus?: unknown })?.settlementStatus ?? '').trim().toUpperCase() || 'UNKNOWN');
  const open = statuses.find((s) => !SETTLED.includes(s));
  return open ? { settled: false, status: open } : { settled: true, status: statuses[0] };
}
