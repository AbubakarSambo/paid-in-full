import { TransferStatus } from '../monnify/dto';

/** App (Monnify-style) bank codes that differ in Nuvion's directory; every other code passes through. */
const BANK_CODE_OVERRIDES: Record<string, string> = {
  '999992': '100004', // OPay
  '999991': '100033', // PalmPay
  '50515': '090405', // Moniepoint
  '50211': '090267', // Kuda
  '50072': '090645', // Nombank
  '00103': '000027', // Globus
  '303': '000029', // Lotus
  '107': '000036', // Optimus
  '105': '000031', // PremiumTrust
  '302': '000026', // Taj
  '102': '000025', // Titan Trust
  '526': '000030', // Parallex
  '035A': '035', // ALAT by Wema settles on Wema
};

export interface NuvionBank {
  code: string;
  name: string;
}

const normaliseName = (s: string) => s.toLowerCase().replace(/bank|plc|nigeria|limited|ltd|[^a-z]/g, '');

/** By code first; the name is only used when exactly one bank in the directory matches it. */
export function findNuvionBank(directory: NuvionBank[], appCode: string, bankName?: string): NuvionBank | null {
  const code = BANK_CODE_OVERRIDES[appCode.trim()] ?? appCode.trim();
  const byCode = directory.find((b) => b.code === code);
  if (byCode) return byCode;
  const wanted = normaliseName(bankName ?? '');
  if (!wanted) return null;
  const byName = directory.filter((b) => normaliseName(b.name) === wanted);
  return byName.length === 1 ? byName[0] : null;
}

export function mapNuvionStatus(raw: unknown): Exclude<TransferStatus, 'NOT_FOUND'> {
  const s = String(raw ?? '').toLowerCase();
  if (s === 'successful') return 'SUCCESS';
  if (s === 'failed' || s === 'cancelled') return 'FAILED';
  if (s === 'reversed') return 'REVERSED';
  return 'PENDING'; // new / pending / processing / anything unknown stays in flight
}

/** Nuvion puts field-level errors under `validations`. */
export function nuvionErrorMessage(operation: string, status: number, body: unknown): string {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const fields: string[] = [];
  const collect = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    for (const [field, detail] of Object.entries(value)) {
      const message = (detail as { message?: unknown } | null)?.message;
      if (typeof message === 'string') fields.push(`${field}: ${message}`);
    }
  };
  for (const v of Array.isArray(b.validations) ? b.validations : [b.validations]) collect(v);
  collect(b.errors);
  const message = typeof b.message === 'string' ? b.message : 'Request failed';
  return `Nuvion (${operation}): ${message}${fields.length ? ` — ${fields.join('; ')}` : ''} (HTTP ${status})`;
}

/** Banks reject accents and most punctuation in narrations. */
export function bankSafeNarration(narration: string): string {
  const clean = narration
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 .,/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return clean || 'Vendor payment';
}
