import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { TransferStatusResult } from '../monnify/dto';
import { NuvionBank, bankSafeNarration, findNuvionBank, mapNuvionStatus, nuvionErrorMessage } from './nuvion.util';

export class NuvionRequestError extends BadRequestException {
  constructor(
    message: string,
    public readonly httpStatus: number,
    public readonly body?: unknown,
  ) {
    super(message);
  }
}

/** Thrown for anything that fails before POST /transfers: no money can have moved. */
export class NuvionNotSentError extends BadRequestException {}

export function classifyNuvionError(error: unknown): 'NOT_SENT' | 'DUPLICATE' | 'UNKNOWN' {
  if (error instanceof NuvionNotSentError) return 'NOT_SENT';
  if (!(error instanceof NuvionRequestError)) return 'UNKNOWN';
  if (error.httpStatus === 409) return 'DUPLICATE'; // the reference exists; a status check reads it
  // Only the documented refusals prove nothing was created.
  return [400, 401, 403, 404, 422, 429].includes(error.httpStatus) ? 'NOT_SENT' : 'UNKNOWN';
}

export interface NuvionTransferParams {
  amount: number;
  reference: string;
  narration: string;
  destinationAccountNumber: string;
  destinationBankCode: string;
  destinationAccountName: string;
  destinationBankName?: string;
  /** Called just before money is submitted; returning false stops the transfer. */
  beforeSubmit?: () => Promise<boolean>;
}

export interface NuvionTransferResult {
  status: Exclude<TransferStatusResult['status'], 'NOT_FOUND'>;
  message?: string;
  raw: unknown;
}

interface Recipient {
  counterpartyId: string;
  paymentDetailId: string;
}

/**
 * Vendors' addresses are not collected, so a Lagos placeholder is sent. Live NGN transfers are
 * refused without a state and postal code, although the docs call them optional. The docs name the
 * field `state_or_province`; the refusal names `state`, so both are sent.
 */
const PLACEHOLDER_ADDRESS = { line1: 'Not provided', city: 'Lagos', state: 'Lagos', state_or_province: 'Lagos', postal_code: '100001', country: 'NG' };

const MOCK_TRANSFERS = new Map<string, TransferStatusResult['status']>();
type Json = Record<string, any>;

@Injectable()
export class NuvionService {
  private readonly logger = new Logger(NuvionService.name);
  private bankCache: { list: NuvionBank[]; expiresAt: number } | null = null;
  private accountCache: { id: string; expiresAt: number } | null = null;
  private readonly creating = new Map<string, Promise<Recipient>>();

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  get mockMode(): boolean {
    return this.config.get<boolean>('nuvion.mockMode') === true;
  }

  get configured(): boolean {
    return this.mockMode || !!this.config.get<string>('nuvion.apiKey');
  }

  private async request(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<Json> {
    const apiKey = this.config.get<string>('nuvion.apiKey');
    if (!apiKey) throw new NuvionNotSentError('Nuvion is not set up on the server (missing API key)');
    const operation = `${method} ${path.split('?')[0]}`;
    let res: Response;
    let json: Json | null = null;
    try {
      res = await fetch(`${this.config.get<string>('nuvion.baseUrl')}${path}`, {
        method,
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      try {
        json = JSON.parse(text) as Json;
      } catch {
        json = null;
      }
    } catch (error) {
      throw new NuvionRequestError(`Nuvion (${operation}): ${(error as Error).message}`, 0);
    }
    if (!res.ok) throw new NuvionRequestError(nuvionErrorMessage(operation, res.status, json), res.status, json);
    if (!json) throw new NuvionRequestError(`Nuvion (${operation}): unreadable response (HTTP ${res.status})`, 0);
    return json;
  }

  // ─── Account / balance ──────────────────────────────────────────────────

  private async ngnAccount(): Promise<{ id: string; available: number | null }> {
    const json = await this.request('GET', '/accounts?limit=50&currency=NGN');
    const wanted = this.config.get<string>('nuvion.accountId');
    const account = ((json.data?.data ?? []) as Json[]).find(
      (a) => String(a.currency).toUpperCase() === 'NGN' && a.status === 'active' && (!wanted || a.id === wanted),
    );
    if (!account) throw new NuvionNotSentError('No active NGN account found on Nuvion');
    this.accountCache = { id: String(account.id), expiresAt: Date.now() + 10 * 60_000 };
    const kobo = account.balance?.available;
    return { id: String(account.id), available: typeof kobo === 'number' ? kobo / 100 : null };
  }

  /** NGN available balance in naira. Null means unknown, never zero. */
  async getWalletBalance(): Promise<{ available: number | null; reason: string | null }> {
    if (this.mockMode) return { available: null, reason: null };
    try {
      const { available } = await this.ngnAccount();
      return { available, reason: available === null ? 'Nuvion did not return a balance' : null };
    } catch (error) {
      return { available: null, reason: (error as Error).message };
    }
  }

  // ─── Recipients ─────────────────────────────────────────────────────────

  private async bankDirectory(): Promise<NuvionBank[]> {
    if (this.bankCache && this.bankCache.expiresAt > Date.now()) return this.bankCache.list;
    const json = await this.request('GET', '/bank-codes/NG');
    const list = ((json.data ?? []) as Json[]).map((b) => ({ code: String(b.bank_code), name: String(b.bank_name) }));
    if (list.length) this.bankCache = { list, expiresAt: Date.now() + 6 * 3_600_000 };
    return list;
  }

  private async recipient(params: NuvionTransferParams): Promise<Recipient> {
    const bank = findNuvionBank(await this.bankDirectory(), params.destinationBankCode, params.destinationBankName);
    if (!bank) throw new NuvionNotSentError(`Nuvion does not recognise bank code ${params.destinationBankCode}`);
    const key = `${bank.code}|${params.destinationAccountNumber}`;
    // Lines to the same account are sent in parallel; only one of them creates the recipient.
    let pending = this.creating.get(key);
    if (!pending) {
      pending = this.findOrCreateRecipient(bank, params).finally(() => this.creating.delete(key));
      this.creating.set(key, pending);
    }
    return pending;
  }

  private async findOrCreateRecipient(bank: NuvionBank, params: NuvionTransferParams): Promise<Recipient> {
    const where = { bankCode_accountNumber: { bankCode: bank.code, accountNumber: params.destinationAccountNumber } };
    const saved = await this.prisma.nuvionRecipient.findUnique({ where });
    if (saved) {
      await this.completeAddress(saved.counterpartyId);
      return { counterpartyId: saved.counterpartyId, paymentDetailId: saved.paymentDetailId };
    }

    const name = params.destinationAccountName.trim().slice(0, 100) || 'Vendor';
    const counterparty = await this.request('POST', '/counterparties', {
      type: 'business',
      profile: {
        legal_name: name,
        relationship: 'vendor',
        email: 'payouts@paidinfull.app',
        registered_address: PLACEHOLDER_ADDRESS,
      },
    });
    const counterpartyId = counterparty.data?.id as string | undefined;
    if (!counterpartyId) throw new NuvionNotSentError('Nuvion did not return a counterparty id');
    const detail = await this.request('POST', '/payment-details', {
      payment_method: 'bank-transfer',
      currency: 'NGN',
      country: 'NG',
      account_holder_name: name,
      counterparty_id: counterpartyId,
      bank_code: bank.code,
      bank_name: bank.name,
      account_number: params.destinationAccountNumber,
    });
    const paymentDetailId = detail.data?.id as string | undefined;
    if (!paymentDetailId) throw new NuvionNotSentError('Nuvion did not return a payment detail id');
    const data = { counterpartyId, paymentDetailId, accountHolderName: name };
    await this.prisma.nuvionRecipient.upsert({
      where,
      create: { bankCode: bank.code, accountNumber: params.destinationAccountNumber, ...data },
      update: data,
    });
    return { counterpartyId, paymentDetailId };
  }

  /** Recipients saved before the address was complete are filled in; the transfer reports any problem left. */
  private async completeAddress(counterpartyId: string) {
    try {
      await this.request('PATCH', `/counterparties/${encodeURIComponent(counterpartyId)}`, { profile: { registered_address: PLACEHOLDER_ADDRESS } });
    } catch (error) {
      this.logger.warn(`Could not update the address of Nuvion counterparty ${counterpartyId}: ${(error as Error).message}`);
    }
  }

  // ─── Transfers ──────────────────────────────────────────────────────────

  /** Throws; callers use classifyNuvionError() to tell "definitely not sent" from "outcome unknown". */
  async initiateSingleTransfer(params: NuvionTransferParams): Promise<NuvionTransferResult> {
    if (this.mockMode) {
      if (params.beforeSubmit && !(await params.beforeSubmit())) throw new NuvionNotSentError('Transfer stopped before sending');
      const status: NuvionTransferResult['status'] = params.destinationAccountNumber.endsWith('0000') ? 'FAILED' : 'SUCCESS';
      MOCK_TRANSFERS.set(params.reference, status);
      return { status, message: status === 'FAILED' ? 'Declined (test mode)' : undefined, raw: { mock: true, status } };
    }

    let recipient: Recipient;
    let accountId: string;
    try {
      recipient = await this.recipient(params);
      accountId = this.accountCache && this.accountCache.expiresAt > Date.now() ? this.accountCache.id : (await this.ngnAccount()).id;
    } catch (error) {
      throw new NuvionNotSentError((error as Error).message);
    }
    if (params.beforeSubmit && !(await params.beforeSubmit())) throw new NuvionNotSentError('Transfer stopped before sending');

    const json = await this.request('POST', '/transfers', {
      account_id: accountId,
      payment_detail_id: recipient.paymentDetailId,
      counterparty_id: recipient.counterpartyId,
      currency: 'NGN',
      amount: Math.round(params.amount * 100), // kobo
      payment_type: 'bank-transfer',
      narration: bankSafeNarration(params.narration),
      unique_reference: params.reference,
    });
    const status = mapNuvionStatus(json.data?.status);
    return { status, message: (json.data?.status_reason as string | undefined) || undefined, raw: json };
  }

  /** NOT_FOUND only when Nuvion answers with an empty list; every doubt throws so the leg stays locked. */
  async getTransferStatus(reference: string): Promise<TransferStatusResult> {
    if (this.mockMode) return { status: MOCK_TRANSFERS.get(reference) ?? 'NOT_FOUND' };
    const json = await this.request('GET', `/transfers?unique_reference=${encodeURIComponent(reference)}&limit=1`);
    const list = json.data?.data as Json[] | undefined;
    if (!Array.isArray(list)) throw new NuvionRequestError('Nuvion (GET /transfers): unexpected response shape', 0);
    if (!list.length) return { status: 'NOT_FOUND' };
    const transfer = list.find((t) => t.unique_reference === reference);
    if (!transfer) {
      this.logger.error(`Nuvion returned a different transfer when asked for ${reference}`);
      throw new NuvionRequestError('Nuvion (GET /transfers): the answer was for another transfer', 0);
    }
    return { status: mapNuvionStatus(transfer.status), message: (transfer.status_reason as string | undefined) || undefined, raw: transfer };
  }
}
