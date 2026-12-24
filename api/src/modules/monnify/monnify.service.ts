import { BadRequestException, Inject, Injectable, Logger, ServiceUnavailableException, UnauthorizedException, UnprocessableEntityException, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { runMonnifyCollectionHooks } from '../invoices/collection-hook';
import { WalletService } from '../wallet/wallet.service';
import { decryptSecret, encryptSecret } from '../../common/encryption';
import { PayoutLedgerService } from '../wallet/payout-ledger.service';
import {
  CreateReservedAccountParams,
  CreateReservedAccountResult,
  InitializeTransactionParams,
  InitializeTransactionResult,
  InitiateSingleTransferParams,
  InitiateSingleTransferResult,
  MonnifyBank,
  ReservedAccountDetails,
  ReservedAccountTransaction,
  TransferStatus,
  TransferStatusResult,
  VerifyBankAccountResult,
} from './dto';

/**
 * Error from a Monnify call. httpStatus 0 = the request never got an answer (network/timeout),
 * so the outcome of a money-moving call is unknown.
 */
export class MonnifyRequestError extends BadRequestException {
  constructor(
    message: string,
    public readonly httpStatus: number,
    public readonly body?: unknown,
  ) {
    super(message);
  }
}

/**
 * For a transfer initiation that threw:
 * - NOT_SENT: Monnify answered and refused it (4xx / requestSuccessful=false): safe to mark failed.
 * - DUPLICATE: the reference already exists, so an earlier attempt reached Monnify: awaiting.
 * - REPEAT_BLOCKED: code D07, refused as too close to a recent transfer: confirmed by status check like DUPLICATE.
 * - UNKNOWN: no definitive answer (network, timeout, 5xx): must not be treated as failed.
 */
export function classifyTransferError(error: unknown): 'NOT_SENT' | 'DUPLICATE' | 'REPEAT_BLOCKED' | 'UNKNOWN' {
  if (!(error instanceof MonnifyRequestError)) return 'UNKNOWN';
  if ((error.body as { responseCode?: string } | undefined)?.responseCode === 'D07' && /duplicate request/i.test(error.message)) {
    return 'REPEAT_BLOCKED';
  }
  if (/duplicate|already exist|already been used|reference.*(exists|used)/i.test(error.message)) return 'DUPLICATE';
  if (error.httpStatus === 0 || error.httpStatus >= 500 || error.httpStatus === 408) return 'UNKNOWN';
  return 'NOT_SENT';
}

/** Monnify explains a transfer outcome in `comment` (e.g. insufficient balance); other fields are fallbacks. */
export function transferMessage(body: unknown): string | undefined {
  const b = (body ?? {}) as Record<string, unknown>;
  return [b.comment, b.responseMessage, b.transactionDescription].find((v): v is string => typeof v === 'string' && !!v.trim());
}

function mapTransferStatus(status: string | undefined | null): TransferStatus {
  const s = (status ?? '').toUpperCase();
  if (s === 'SUCCESS' || s === 'SUCCESSFUL' || s === 'COMPLETED') return 'SUCCESS';
  if (s === 'REVERSED' || s === 'REVERSAL') return 'REVERSED';
  if (s === 'FAILED' || s === 'REJECTED' || s === 'EXPIRED' || s === 'CANCELLED' || s === 'DECLINED') return 'FAILED';
  return 'PENDING';
}

function mockNuban(seed: string): string {
  const digits = BigInt(`0x${createHash('sha256').update(seed).digest('hex').slice(0, 12)}`).toString().padStart(8, '0');
  return `90${digits.slice(-8)}`;
}

/** In-process registry backing mock-mode status queries (deterministic per reference). */
const MOCK_TRANSFERS = new Map<string, { status: 'SUCCESS' | 'FAILED'; amount: number }>();

// A representative subset of Nigerian banks Monnify's disbursement/verify-account endpoints
// support, keyed by their Monnify bank code. Used verbatim in mock mode; in live mode this is
// only a fallback if GET /api/v1/banks itself fails, since the real list is fetched live.
const FALLBACK_BANKS: MonnifyBank[] = [
  { name: 'Access Bank', code: '044' },
  { name: 'Guaranty Trust Bank', code: '058' },
  { name: 'Zenith Bank', code: '057' },
  { name: 'United Bank for Africa', code: '033' },
  { name: 'First Bank of Nigeria', code: '011' },
  { name: 'Fidelity Bank', code: '070' },
  { name: 'Union Bank of Nigeria', code: '032' },
  { name: 'Sterling Bank', code: '232' },
  { name: 'Wema Bank', code: '035' },
  { name: 'Ecobank Nigeria', code: '050' },
  { name: 'Polaris Bank', code: '076' },
  { name: 'First City Monument Bank', code: '214' },
  { name: 'Stanbic IBTC Bank', code: '221' },
  { name: 'Unity Bank', code: '215' },
  { name: 'Keystone Bank', code: '082' },
  { name: 'Providus Bank', code: '101' },
  { name: 'Moniepoint MFB', code: '50515' },
  { name: 'OPay', code: '999992' },
  { name: 'PalmPay', code: '999991' },
  { name: 'Kuda Bank', code: '50211' },
];

// How long before its real expiry we treat a cached OAuth token as stale, mirroring
// moniepoint.service.ts's TOKEN_REFRESH_BUFFER_MS.
const TOKEN_REFRESH_BUFFER_MS = 60_000;

function bankNameOf(code: string | undefined | null): string | null {
  if (!code) return null;
  return FALLBACK_BANKS.find((b) => b.code === code)?.name ?? code;
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

/** Credentials of one company's own Monnify account. */
export interface MonnifyAccount {
  apiKey: string;
  secretKey: string;
  sourceAccountNumber: string;
}

const DEV_ENCRYPTION_KEY = 'dev-only-insecure-key-change-me';
const OWN_NOT_SET_UP = "This company's Monnify keys are not saved. Nothing was sent.";

@Injectable()
export class MonnifyService {
  private readonly logger = new Logger(MonnifyService.name);
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly secretKey?: string;
  private readonly contractCode?: string;
  private readonly relayUrl?: string;
  private readonly relaySharedSecret?: string;
  /** Platform Monnify wallet that funds disbursements (MONNIFY_SOURCE_ACCOUNT_NUMBER). */
  private readonly sourceAccountNumber?: string;

  /** One token per set of credentials: the platform's under "", a company's under its key pair. */
  private readonly tokens = new Map<string, CachedToken>();

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => WalletService))
    private readonly walletService: WalletService,
    @Inject(forwardRef(() => PayoutLedgerService))
    private readonly payoutLedger: PayoutLedgerService,
    private readonly moduleRef: ModuleRef,
  ) {
    this.baseUrl = this.configService.get<string>('monnify.baseUrl') || 'https://sandbox.monnify.com';
    this.apiKey = this.configService.get<string>('monnify.apiKey');
    this.secretKey = this.configService.get<string>('monnify.secretKey');
    this.contractCode = this.configService.get<string>('monnify.contractCode');
    this.relayUrl = this.configService.get<string>('monnify.relayUrl');
    this.relaySharedSecret = this.configService.get<string>('monnify.relaySharedSecret');
    this.sourceAccountNumber = process.env.MONNIFY_SOURCE_ACCOUNT_NUMBER;
  }

  get mockMode(): boolean {
    return this.isMockMode;
  }

  private get isMockMode(): boolean {
    return this.configService.get<boolean>('monnify.mockMode') === true;
  }

  /**
   * Single low-level HTTP entrypoint for every real Monnify call. If MONNIFY_RELAY_URL is set,
   * requests are forwarded through that relay (POST {relayUrl}/forward with the target
   * path/method/body/baseUrl, authenticated via the `x-relay-secret` header) instead of hitting
   * Monnify directly — see configuration.ts's comment on why (Railway doesn't guarantee a static
   * outbound IP, and Monnify disbursement calls require the platform's contract IP to be
   * whitelisted). Contract matches monnify-relay/index.js exactly: it only exposes `POST /forward`
   * and `GET /health`, checks `x-relay-secret` (not Authorization), and expects a JSON body of
   * `{ method, path, headers, body, baseUrl }`.
   */
  private async rawRequest<T>(
    path: string,
    method: 'GET' | 'POST',
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    let res: Response;
    try {
      res = this.relayUrl
        ? await fetch(`${this.relayUrl.replace(/\/$/, '')}/forward`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-relay-secret': this.relaySharedSecret ?? '' },
            // The relay forwards `headers` verbatim and adds none of its own, so the JSON content type must travel
            // with the body. Without it Monnify answers a bare 500 / code 99 (this is what rejected the first payouts).
            body: JSON.stringify({
              method,
              path,
              headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extraHeaders },
              body,
              baseUrl: this.baseUrl,
            }),
            signal: AbortSignal.timeout(30_000),
          })
        : await fetch(`${this.baseUrl}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json', ...extraHeaders },
            ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
            signal: AbortSignal.timeout(30_000),
          });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'network error';
      this.logger.error(`Monnify ${this.relayUrl ? 'relay ' : ''}request to ${path} got no answer: ${message}`);
      throw new MonnifyRequestError(`Could not reach Monnify: ${message}`, 0);
    }
    const data = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) {
      this.logger.error(`Monnify ${this.relayUrl ? 'relay ' : ''}error on ${path}: status=${res.status} body=${JSON.stringify(data)}`);
      throw new MonnifyRequestError(data?.responseMessage || data?.message || `Monnify API error (${res.status})`, res.status, data);
    }
    if (data && data.requestSuccessful === false) {
      this.logger.warn(`Monnify refused ${path}: ${JSON.stringify(data)}`);
      throw new MonnifyRequestError(data.responseMessage || 'Monnify refused the request', 422, data);
    }
    return data as T;
  }

  /**
   * OAuth token fetch+cache. Best-effort per Monnify's documented auth flow (POST
   * /api/v1/auth/login with HTTP Basic auth of apiKey:secretKey, returning
   * { requestSuccessful, responseBody: { accessToken, expiresIn } }) — structured in the same
   * "unconfirmed, needs real-sandbox verification" spirit as moniepoint.service.ts's auth
   * comments, since this hasn't been run against a live Monnify contract from here.
   */
  private async getAccessToken(account?: MonnifyAccount): Promise<string> {
    if (this.isMockMode) return 'mock-access-token';

    const cacheKey = account ? createHash('sha256').update(`${account.apiKey}:${account.secretKey}`).digest('hex') : '';
    const cached = this.tokens.get(cacheKey);
    if (cached && cached.expiresAt - TOKEN_REFRESH_BUFFER_MS > Date.now()) return cached.accessToken;

    const apiKey = account ? account.apiKey : this.apiKey;
    const secretKey = account ? account.secretKey : this.secretKey;
    if (!apiKey || !secretKey) {
      throw new BadRequestException('Monnify API credentials are not configured');
    }

    const basic = Buffer.from(`${apiKey}:${secretKey}`).toString('base64');
    const result = await this.rawRequest<{
      requestSuccessful: boolean;
      responseBody: { accessToken: string; expiresIn: number };
    }>('/api/v1/auth/login', 'POST', undefined, { Authorization: `Basic ${basic}` });

    const { accessToken, expiresIn } = result.responseBody;
    this.tokens.set(cacheKey, { accessToken, expiresAt: Date.now() + expiresIn * 1000 });
    return accessToken;
  }

  private async authedRequest<T>(path: string, method: 'GET' | 'POST', body?: unknown, account?: MonnifyAccount): Promise<T> {
    const token = await this.getAccessToken(account);
    return this.rawRequest<T>(path, method, body, { Authorization: `Bearer ${token}` });
  }

  async listBanks(): Promise<MonnifyBank[]> {
    if (this.isMockMode) return FALLBACK_BANKS;

    try {
      const result = await this.authedRequest<{
        responseBody: { name: string; code: string }[];
      }>('/api/v1/banks', 'GET');
      return result.responseBody.map((b) => ({ name: b.name, code: b.code }));
    } catch (error) {
      this.logger.warn(`Monnify GET /api/v1/banks failed, falling back to static list: ${error instanceof Error ? error.message : 'unknown error'}`);
      return FALLBACK_BANKS;
    }
  }

  async verifyBankAccount(accountNumber: string, bankCode: string): Promise<VerifyBankAccountResult> {
    if (this.isMockMode) {
      return { accountNumber, accountName: `Mock Account ${accountNumber.slice(-4)}`, bankCode };
    }

    const result = await this.authedRequest<{
      responseBody: { accountNumber: string; accountName: string; bankCode: string };
    }>(`/api/v2/disbursements/account/validate?accountNumber=${accountNumber}&bankCode=${bankCode}`, 'GET');

    return {
      accountNumber: result.responseBody.accountNumber,
      accountName: result.responseBody.accountName,
      bankCode: result.responseBody.bankCode ?? bankCode,
    };
  }

  /**
   * One Monnify single transfer (v2 disbursement). The disbursement service calls this once per
   * transfer leg with a deterministic, idempotent reference. Best-effort per Monnify's public
   * docs (POST /api/v2/disbursements/single, Bearer auth); not yet exercised against a live
   * sandbox from here. ASSUMPTION: transaction 2FA/OTP authorisation is disabled on the
   * contract, otherwise transfers stop at PENDING_AUTHORIZATION (treated as "awaiting").
   *
   * Throws MonnifyRequestError; callers use classifyTransferError() to tell "definitely not
   * sent" from "outcome unknown".
   */
  async initiateSingleTransfer(params: InitiateSingleTransferParams, account?: MonnifyAccount): Promise<InitiateSingleTransferResult> {
    if (this.isMockMode) {
      // Deterministic mock: accounts ending in 0000 are declined, everything else succeeds
      // (asynchronously, via the simulated webhook unless MONNIFY_MOCK_AUTO_COMPLETE=false).
      const declined = params.destinationAccountNumber.endsWith('0000');
      const existing = MOCK_TRANSFERS.get(params.reference);
      if (existing) {
        throw new MonnifyRequestError('Duplicate reference: transfer already exists', 409);
      }
      MOCK_TRANSFERS.set(params.reference, { status: declined ? 'FAILED' : 'SUCCESS', amount: params.amount });
      this.logger.log(`[MOCK] single transfer ref=${params.reference} amount=${params.amount} -> ${declined ? 'FAILED' : 'PENDING'}`);
      if (declined) return { reference: params.reference, status: 'FAILED', message: 'Mock: destination account declined' };
      if (process.env.MONNIFY_MOCK_AUTO_COMPLETE !== 'false') {
        setTimeout(() => {
          this.handleDisbursementEvent(params.reference, 'SUCCESS', undefined, true).catch((err) =>
            this.logger.error(`Mock disbursement completion failed for ${params.reference}: ${err.message}`),
          );
        }, 4000).unref();
      }
      return { reference: params.reference, status: 'PENDING' };
    }

    const result = await this.authedRequest<{
      responseBody: { reference: string; status: string; transactionReference?: string; responseMessage?: string };
    }>('/api/v2/disbursements/single', 'POST', {
      amount: params.amount,
      reference: params.reference,
      narration: params.narration.slice(0, 100),
      destinationBankCode: params.destinationBankCode,
      destinationAccountNumber: params.destinationAccountNumber,
      destinationAccountName: params.destinationAccountName,
      currency: 'NGN',
      // A company's transfer always leaves its own wallet.
      sourceAccountNumber: account ? account.sourceAccountNumber : params.sourceAccountNumber ?? this.sourceAccountNumber,
    }, account);

    return {
      reference: result.responseBody.reference ?? params.reference,
      status: mapTransferStatus(result.responseBody.status) === 'SUCCESS'
        ? 'SUCCESS'
        : mapTransferStatus(result.responseBody.status) === 'FAILED'
          ? 'FAILED'
          : 'PENDING',
      monnifyTransactionReference: result.responseBody.transactionReference,
      message: transferMessage(result.responseBody),
      raw: result.responseBody,
    };
  }

  /**
   * Re-queries one transfer (GET /api/v2/disbursements/single/summary?reference=). A "not found"
   * answer is returned as NOT_FOUND; anything else that fails is thrown (outcome unknown).
   * Mock mode answers from the in-process registry: sent references resolve to their
   * deterministic outcome, unknown references are NOT_FOUND.
   */
  async getTransferStatus(reference: string, account?: MonnifyAccount): Promise<TransferStatusResult> {
    if (this.isMockMode) {
      const t = MOCK_TRANSFERS.get(reference);
      if (!t) return { status: 'NOT_FOUND', message: 'Mock: no transfer with this reference' };
      return { status: t.status, message: t.status === 'FAILED' ? 'Mock: destination account declined' : undefined };
    }
    try {
      const result = await this.authedRequest<{
        responseBody: { status: string; reference: string; amount?: number; responseMessage?: string };
      }>(`/api/v2/disbursements/single/summary?reference=${encodeURIComponent(reference)}`, 'GET', undefined, account);
      return {
        status: mapTransferStatus(result.responseBody?.status),
        message: transferMessage(result.responseBody),
        raw: result.responseBody,
      };
    } catch (error) {
      if (error instanceof MonnifyRequestError && (error.httpStatus === 404 || /not\s*found|could not find|does not exist/i.test(error.message))) {
        return { status: 'NOT_FOUND', message: error.message };
      }
      throw error;
    }
  }

  /**
   * Monnify Reserved Accounts v2 (POST /api/v2/bank-transfer/reserved-accounts). BVN or NIN is
   * mandatory under current CBN rules. Unconfirmed against a live sandbox.
   */
  async createReservedAccount(params: CreateReservedAccountParams): Promise<CreateReservedAccountResult> {
    if (this.isMockMode) {
      return {
        accountReference: params.accountReference,
        accountNumber: mockNuban(params.accountReference),
        accountName: params.accountName,
        bankName: 'Moniepoint MFB (mock)',
        bankCode: '50515',
        contractCode: params.contractCode ?? 'MOCK-CONTRACT',
      };
    }
    const contractCode = params.contractCode ?? this.contractCode;
    if (!contractCode) throw new BadRequestException('Monnify contract code is not configured');

    const result = await this.authedRequest<{
      responseBody: {
        accountReference: string;
        accountName?: string;
        contractCode?: string;
        accounts: { bankName: string; bankCode: string; accountNumber: string; accountName?: string }[];
      };
    }>('/api/v2/bank-transfer/reserved-accounts', 'POST', {
      accountReference: params.accountReference,
      accountName: params.accountName,
      currencyCode: params.currencyCode ?? 'NGN',
      contractCode,
      customerEmail: params.customerEmail,
      customerName: params.customerName,
      ...(params.bvn && { bvn: params.bvn }),
      ...(params.nin && { nin: params.nin }),
      getAllAvailableBanks: false,
      preferredBanks: ['50515'],
    });

    const account = result.responseBody.accounts[0];
    return {
      accountReference: result.responseBody.accountReference,
      accountNumber: account.accountNumber,
      accountName: account.accountName ?? result.responseBody.accountName,
      bankName: account.bankName,
      bankCode: account.bankCode,
      contractCode: result.responseBody.contractCode ?? contractCode,
    };
  }

  /** GET /api/v2/bank-transfer/reserved-accounts/{accountReference}; null when Monnify has none. */
  async getReservedAccount(accountReference: string): Promise<ReservedAccountDetails | null> {
    if (this.isMockMode) {
      return {
        accountReference,
        accountName: 'Mock Reserved Account',
        contractCode: 'MOCK-CONTRACT',
        accounts: [{ accountNumber: mockNuban(accountReference), bankName: 'Moniepoint MFB (mock)', bankCode: '50515' }],
      };
    }
    try {
      const result = await this.authedRequest<{
        responseBody: {
          accountReference: string;
          accountName?: string;
          contractCode?: string;
          accounts: { accountNumber: string; bankName?: string; bankCode?: string; accountName?: string }[];
        };
      }>(`/api/v2/bank-transfer/reserved-accounts/${encodeURIComponent(accountReference)}`, 'GET');
      return result.responseBody ?? null;
    } catch (error) {
      if (error instanceof MonnifyRequestError && (error.httpStatus === 404 || /not\s*found|does not exist/i.test(error.message))) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Recent collections on a reserved account (GET /api/v1/bank-transfer/reserved-accounts/
   * transactions). Field names per Monnify docs, unconfirmed live. Mock mode returns one
   * deterministic ₦1,000,000 transfer per day for the last three days.
   */
  async listReservedAccountTransactions(accountReference: string, size = 50): Promise<ReservedAccountTransaction[]> {
    if (this.isMockMode) {
      const tag = createHash('sha256').update(accountReference).digest('hex').slice(0, 6).toUpperCase();
      return [0, 1, 2].map((d) => {
        const day = new Date(Date.now() - d * 86_400_000);
        const ymd = day.toISOString().slice(0, 10).replace(/-/g, '');
        return {
          reference: `MNFY|MOCK|${tag}|${ymd}`,
          amount: 1_000_000,
          status: 'PAID',
          paidAt: new Date(`${day.toISOString().slice(0, 10)}T09:00:00Z`),
          payerName: 'Mock Funding Ltd',
          payerBank: 'Guaranty Trust Bank',
          payerAccountNumber: '0123456789',
        };
      });
    }
    const result = await this.authedRequest<{
      responseBody: {
        content: Array<{
          transactionReference: string;
          paymentReference?: string;
          amount?: number;
          amountPaid?: number;
          settlementAmount?: number;
          paymentStatus?: string;
          completedOn?: string;
          paidOn?: string;
          customerDTO?: { name?: string };
          paymentSourceInformation?: Array<{ accountName?: string; accountNumber?: string; bankCode?: string }>;
        }>;
      };
    }>(`/api/v1/bank-transfer/reserved-accounts/transactions?accountReference=${encodeURIComponent(accountReference)}&page=0&size=${size}`, 'GET');
    return (result.responseBody?.content ?? []).map((t) => {
      const src = t.paymentSourceInformation?.[0];
      return {
        reference: t.transactionReference,
        amount: Number(t.amountPaid ?? t.amount ?? 0),
        settlementAmount: t.settlementAmount != null ? Number(t.settlementAmount) : null,
        status: (t.paymentStatus ?? '').toUpperCase(),
        paidAt: t.completedOn || t.paidOn ? new Date((t.completedOn || t.paidOn) as string) : null,
        payerName: src?.accountName ?? t.customerDTO?.name ?? null,
        payerBank: bankNameOf(src?.bankCode),
        payerAccountNumber: src?.accountNumber ?? null,
      };
    });
  }

  /**
   * Live balance of the Monnify disbursement wallet (GET /api/v2/disbursements/wallet-balance).
   * `available: null` means "unknown" (unreachable / not configured), never zero.
   */
  async getWalletBalance(account?: MonnifyAccount): Promise<{ available: number | null; reason: string | null }> {
    if (this.isMockMode) return { available: null, reason: null };
    const source = account ? account.sourceAccountNumber : this.sourceAccountNumber;
    if (!source) return { available: null, reason: 'MONNIFY_SOURCE_ACCOUNT_NUMBER is not set' };
    try {
      const res = await this.authedRequest<{ responseBody?: { availableBalance?: number | string; walletBalance?: number | string } }>(
        `/api/v2/disbursements/wallet-balance?accountNumber=${encodeURIComponent(source)}`,
        'GET',
        undefined,
        account,
      );
      const n = Number(res.responseBody?.availableBalance ?? res.responseBody?.walletBalance);
      return Number.isFinite(n) ? { available: n, reason: null } : { available: null, reason: 'Monnify returned no wallet balance' };
    } catch (error) {
      return { available: null, reason: (error as Error).message };
    }
  }

  /**
   * Replays PAID transactions on one reserved account through the same path a webhook takes (invoicing /
   * mandate hooks first, then billing or wallet). Listing them from Monnify's API is authoritative, so no
   * further verification is needed. Every handler is idempotent on the transaction reference.
   */
  async replayAccountCollections(accountReference: string): Promise<{ checked: number }> {
    const txs = await this.listReservedAccountTransactions(accountReference);
    for (const t of txs) {
      if (t.status !== 'PAID' || !(t.amount > 0)) continue;
      const claimed = await runMonnifyCollectionHooks({
        eventType: 'SUCCESSFUL_TRANSACTION',
        data: {
          transactionReference: t.reference,
          paymentReference: t.reference,
          amountPaid: t.amount,
          paidOn: t.paidAt?.toISOString(),
          product: { type: 'RESERVED_ACCOUNT', reference: accountReference },
          paymentSourceInformation: [{ accountName: t.payerName, accountNumber: t.payerAccountNumber }],
        },
      });
      if (claimed) continue;
      await this.handleCollectionResult({
        transactionReference: t.reference,
        amount: t.settlementAmount ?? t.amount,
        grossAmount: t.amount,
        accountReference,
        payerName: t.payerName ?? undefined,
        payerAccountNumber: t.payerAccountNumber ?? undefined,
        payerBank: t.payerBank ?? undefined,
        paidAt: t.paidAt,
      });
    }
    return { checked: txs.length };
  }

  private pollingCollections = false;

  /**
   * Safety net (Lovable monnify-poll, beyond the wallet): invoice collection accounts of open invoices and
   * each workspace's own subscription-billing account. Skipped in mock mode.
   */
  async pollCollectionAccounts() {
    if (this.isMockMode || this.pollingCollections) return { skipped: true as const };
    this.pollingCollections = true;
    const tally = { accounts: 0, checked: 0, errors: 0, skipped: false as const };
    try {
      const [invoices, billing] = await Promise.all([
        this.prisma.invoice.findMany({
          where: { docType: 'INVOICE', status: { in: ['DRAFT', 'SENT', 'PARTIALLY_PAID', 'OVERDUE'] }, collectionAccountRef: { not: null } },
          select: { collectionAccountRef: true },
        }),
        this.prisma.workspace.findMany({ where: { billingAccountRef: { not: null }, status: { not: 'DEAD' } }, select: { billingAccountRef: true } }),
      ]);
      const refs = new Set<string>([...invoices.map((i) => i.collectionAccountRef!), ...billing.map((w) => w.billingAccountRef!)]);
      for (const ref of refs) {
        try {
          const r = await this.replayAccountCollections(ref);
          tally.accounts++;
          tally.checked += r.checked;
        } catch (error) {
          tally.errors++;
          this.logger.warn(`Collection poll failed for ${ref}: ${(error as Error).message}`);
        }
      }
      if (tally.errors) this.logger.log(`Collection poll: ${JSON.stringify(tally)}`);
    } finally {
      this.pollingCollections = false;
    }
    return tally;
  }

  /** GET /api/v2/transactions/{transactionReference}: authoritative check of a collection. */
  async getCollectionStatus(transactionReference: string): Promise<{ paid: boolean; amount: number; settlementAmount?: number } | null> {
    if (this.isMockMode) return null;
    try {
      const result = await this.authedRequest<{ responseBody: { paymentStatus?: string; amountPaid?: number; settlementAmount?: number } }>(
        `/api/v2/transactions/${encodeURIComponent(transactionReference)}`,
        'GET',
      );
      return {
        paid: (result.responseBody?.paymentStatus ?? '').toUpperCase() === 'PAID',
        amount: Number(result.responseBody?.amountPaid ?? 0),
        settlementAmount: result.responseBody?.settlementAmount != null ? Number(result.responseBody.settlementAmount) : undefined,
      };
    } catch (error) {
      if (error instanceof MonnifyRequestError && error.httpStatus === 404) return { paid: false, amount: 0 };
      throw error;
    }
  }

  /** GET /api/v1/settlement-detail: how one collection (by Monnify's transaction reference) was settled. */
  async getSettlementDetail(transactionReference: string): Promise<unknown> {
    const result = await this.authedRequest<{ responseBody?: unknown }>(
      `/api/v1/settlement-detail?transactionReference=${encodeURIComponent(transactionReference)}`,
      'GET',
    );
    return result.responseBody ?? null;
  }

  /** Used by WalletService.topUp for a card-charge / one-off virtual account top-up reference. */
  async initializeTransaction(params: InitializeTransactionParams): Promise<InitializeTransactionResult> {
    if (this.isMockMode) {
      const reference = params.reference;
      setTimeout(() => {
        this.simulateCollectionWebhook(reference, params.amount).catch((err) =>
          this.logger.error(`Mock Monnify top-up completion failed for ${reference}: ${err.message}`),
        );
      }, 4000).unref();
      return { reference, checkoutUrl: `https://sandbox.monnify.com/mock-checkout/${reference}` };
    }

    if (!this.contractCode) {
      throw new BadRequestException('Monnify contract code is not configured');
    }

    const result = await this.authedRequest<{
      responseBody: { transactionReference: string; checkoutUrl?: string };
    }>('/api/v1/merchant/transactions/init-transaction', 'POST', {
      amount: params.amount,
      customerName: params.customerName,
      customerEmail: params.customerEmail,
      paymentReference: params.reference,
      paymentDescription: 'Wallet top-up',
      currencyCode: 'NGN',
      contractCode: this.contractCode,
      redirectUrl: params.redirectUrl,
    });

    return { reference: result.responseBody.transactionReference, checkoutUrl: result.responseBody.checkoutUrl };
  }

  // ─── A company's own Monnify account ──────────────────────────────────────

  private get encryptionKey(): string {
    return this.configService.get<string>('monnify.encryptionKey') || DEV_ENCRYPTION_KEY;
  }

  encrypt(secret: string): string {
    if (process.env.NODE_ENV === 'production' && this.encryptionKey === DEV_ENCRYPTION_KEY) {
      throw new BadRequestException('Keys cannot be stored: MONNIFY_ENCRYPTION_KEY is not set on the server');
    }
    return encryptSecret(secret, this.encryptionKey);
  }

  /** Whether these are the platform's own key or wallet, which no company may claim. */
  isPlatformAccount(apiKey: string, sourceAccountNumber: string): boolean {
    return apiKey === this.apiKey || sourceAccountNumber === this.sourceAccountNumber;
  }

  /** Never falls back to the platform's credentials: a company without keys has no account. */
  async companyAccount(workspaceId: string): Promise<MonnifyAccount | null> {
    const own = await this.prisma.monnifyConnection.findUnique({ where: { workspaceId } });
    return own
      ? {
          apiKey: decryptSecret(own.apiKeyEnc, this.encryptionKey),
          secretKey: decryptSecret(own.secretKeyEnc, this.encryptionKey),
          sourceAccountNumber: own.sourceAccountNumber,
        }
      : null;
  }

  async companyWalletBalance(workspaceId: string) {
    const account = await this.companyAccount(workspaceId);
    return account ? this.getWalletBalance(account) : { available: null, reason: OWN_NOT_SET_UP };
  }

  async companyTransfer(workspaceId: string, params: InitiateSingleTransferParams) {
    const account = await this.companyAccount(workspaceId);
    // 422 reads as "refused, nothing sent".
    if (!account) throw new MonnifyRequestError(OWN_NOT_SET_UP, 422);
    return this.initiateSingleTransfer(params, account);
  }

  async companyTransferStatus(workspaceId: string, reference: string): Promise<TransferStatusResult> {
    const account = await this.companyAccount(workspaceId);
    // Unknown, never NOT_FOUND: the leg must stay locked.
    if (!account) throw new MonnifyRequestError("This company's Monnify keys are not saved", 0);
    return this.getTransferStatus(reference, account);
  }

  /**
   * Payment events from a company's own account. The company holds the signing secret, so an event
   * may only touch its own payments, and the outcome is always read back from Monnify.
   */
  async processCompanyWebhook(workspaceId: string, rawBody: string, signature: string | undefined): Promise<{ received: boolean; handled?: string }> {
    const account = await this.companyAccount(workspaceId);
    if (!account || !signature) throw new UnauthorizedException('Invalid webhook signature');
    const expected = Buffer.from(createHmac('sha512', account.secretKey).update(rawBody).digest('hex'));
    const received = Buffer.from(signature);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) throw new UnauthorizedException('Invalid webhook signature');

    let parsed: any;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      throw new BadRequestException('Invalid JSON payload');
    }
    // Money arriving in their wallet needs no record: its balance is read live.
    if (!String(parsed?.eventType ?? '').toUpperCase().includes('DISBURSEMENT')) return { received: true };
    const data = parsed?.eventData ?? parsed?.data ?? {};
    const reference: unknown = data.reference ?? data.transactionReference;
    if (typeof reference !== 'string' || !reference) return { received: true };

    const leg = await this.prisma.batchItemPayout.findFirst({
      where: { workspaceId, provider: 'monnify_own', OR: [{ transferReference: reference }, { reference }] },
      select: { transferReference: true, reference: true },
    });
    if (!leg) return { received: true, handled: 'UNKNOWN_REFERENCE' };
    const transferReference = leg.transferReference ?? leg.reference;

    const check = await this.getTransferStatus(transferReference, account).catch((e) => {
      throw new ServiceUnavailableException(`Could not verify transfer with Monnify: ${(e as Error).message}`);
    });
    if (check.status !== 'SUCCESS' && check.status !== 'FAILED' && check.status !== 'REVERSED') return { received: true };
    await this.payoutLedger.applyTransferOutcome(transferReference, check.status, {
      message: check.message ?? transferMessage(data),
      confirmed: true,
      source: 'webhook',
    });
    return { received: true, handled: 'DISBURSEMENT' };
  }

  /**
   * Whether an unsigned / mismatched webhook is rejected outright (401). On by default for live
   * traffic; MONNIFY_ENFORCE_WEBHOOK_SIGNATURE=false is the explicit escape hatch (e.g. if Monnify
   * ever changes the signed string and deliveries must keep flowing while it is investigated).
   * Mock mode has no secret to sign with, so it never enforces.
   */
  get enforceWebhookSignature(): boolean {
    if (this.isMockMode) return false;
    return process.env.MONNIFY_ENFORCE_WEBHOOK_SIGNATURE !== 'false';
  }

  /**
   * Monnify signs webhooks with `monnify-signature` = HMAC-SHA512(clientSecret, raw body).
   * Defence in depth: even with enforcement switched off, an unsigned/mismatched webhook is only a
   * hint — the outcome is re-queried from the Monnify API before anything is applied (see
   * processWebhook), so a forged payload can never mark a transfer failed (which would make it
   * re-payable) or credit a wallet.
   */
  verifyWebhookSignature(rawBody: string, receivedSignature: string | undefined): boolean {
    if (!this.secretKey || !receivedSignature) return false;
    const computed = createHmac('sha512', this.secretKey).update(rawBody).digest('hex');
    const a = Buffer.from(computed);
    const b = Buffer.from(receivedSignature);
    const ok = a.length === b.length && timingSafeEqual(a, b);
    if (!ok) this.logger.warn('Monnify webhook signature mismatch');
    return ok;
  }

  /**
   * Routes a Monnify webhook. Event types per Monnify docs: SUCCESSFUL_TRANSACTION (collection),
   * SUCCESSFUL_DISBURSEMENT / FAILED_DISBURSEMENT / REVERSED_DISBURSEMENT (payouts).
   * Every handler is idempotent: a re-delivered event is a no-op.
   */
  async processWebhook(rawBody: string, signatureHeader: string | undefined): Promise<{ received: boolean; handled?: string }> {
    let parsed: any;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      throw new BadRequestException('Invalid JSON payload');
    }

    const signed = this.verifyWebhookSignature(rawBody, signatureHeader);
    if (!signed && this.enforceWebhookSignature) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
    if (!signed && !this.isMockMode) {
      this.logger.warn('Accepting an unsigned/mismatched Monnify webhook (enforcement is off); outcome will be re-verified with Monnify');
    }
    const trusted = signed || this.isMockMode;

    const eventType = String(parsed?.eventType ?? '').toUpperCase();
    const data = parsed?.eventData ?? parsed?.data ?? {};

    if (eventType === 'SETTLEMENT') {
      // Watch only: keep what Monnify sent, then confirm each pending top-up against the API.
      if (trusted) await this.prisma.monnifySettlementEvent.create({ data: { payload: parsed } });
      void this.walletService.checkSettlements().catch((e) => this.logger.warn(`Settlement check failed: ${(e as Error).message}`));
      return { received: true, handled: 'SETTLEMENT' };
    }

    if (eventType.includes('DISBURSEMENT')) {
      const reference: string | undefined = data.reference ?? data.transactionReference;
      if (!reference) {
        this.logger.warn('Monnify disbursement webhook without a reference — ignored');
        return { received: true };
      }
      const claimed: TransferStatus = eventType.startsWith('REVERSED')
        ? 'REVERSED'
        : eventType.startsWith('FAILED')
          ? 'FAILED'
          : mapTransferStatus(data.status ?? 'SUCCESS');
      await this.handleDisbursementEvent(reference, claimed, transferMessage(data), trusted);
      return { received: true, handled: 'DISBURSEMENT' };
    }

    if (eventType.includes('TRANSACTION') || eventType.includes('COLLECTION')) {
      const transactionReference: string | undefined = data.transactionReference;
      const paymentReference: string | undefined = data.paymentReference;
      // Gross = what the payer sent (invoices are settled against this). Credit = what actually lands in the
      // Monnify wallet after fees (settlementAmount); the wallet ledger is credited with this, as Lovable did.
      const amount = Number(data.amountPaid ?? data.amount ?? 0);
      const paymentStatus = String(data.paymentStatus ?? 'PAID').toUpperCase();
      if ((!transactionReference && !paymentReference) || !(amount > 0)) {
        this.logger.warn('Monnify collection webhook without reference/amount — ignored');
        return { received: true };
      }
      if (paymentStatus !== 'PAID' && paymentStatus !== 'OVERPAID') return { received: true, handled: 'IGNORED_UNPAID' };

      let confirmedAmount = amount;
      let creditAmount = Number(data.settlementAmount ?? amount);
      if (!trusted) {
        const check = await this.getCollectionStatus(transactionReference ?? paymentReference!).catch((e) => {
          throw new ServiceUnavailableException(`Could not verify collection with Monnify: ${(e as Error).message}`);
        });
        if (!check?.paid) {
          this.logger.warn(`Unverified collection webhook ${transactionReference ?? paymentReference} — Monnify does not report it PAID`);
          return { received: true, handled: 'UNVERIFIED' };
        }
        confirmedAmount = check.amount || amount;
        creditAmount = check.settlementAmount ?? confirmedAmount;
      }
      // Invoicing hook (invoices module): per-invoice collection accounts and client-mandate
      // verifications/charges. Runs after verification; claimed events skip wallet handling.
      if (await runMonnifyCollectionHooks({ eventType, data: { ...data, amountPaid: confirmedAmount } })) {
        return { received: true, handled: 'INVOICING' };
      }
      const src = Array.isArray(data.paymentSourceInformation) ? data.paymentSourceInformation[0] : undefined;
      await this.handleCollectionResult({
        transactionReference,
        paymentReference,
        amount: creditAmount,
        grossAmount: confirmedAmount,
        accountReference: data.product?.reference ?? data.accountReference,
        accountNumber: data.destinationAccountInformation?.accountNumber ?? data.destinationAccountNumber,
        payerName: src?.accountName ?? data.customer?.name ?? data.sourceAccountName,
        payerAccountNumber: src?.accountNumber ?? data.sourceAccountNumber,
        payerBank: bankNameOf(src?.bankCode),
        paidAt: data.paidOn ? new Date(data.paidOn) : null,
      });
      return { received: true, handled: 'COLLECTION' };
    }

    this.logger.log(`Monnify webhook with unhandled eventType="${eventType}" — ignored`);
    return { received: true };
  }

  /**
   * Applies a disbursement outcome. Untrusted (unsigned, live) events are re-queried: the API's
   * answer is applied instead of the payload's claim; an unreachable API throws 503 so Monnify
   * retries the delivery later.
   */
  async handleDisbursementEvent(reference: string, claimed: TransferStatus, message: string | undefined, trusted: boolean) {
    let status = claimed;
    let msg = message;
    if (!trusted) {
      const check = await this.getTransferStatus(reference).catch((e) => {
        throw new ServiceUnavailableException(`Could not verify transfer with Monnify: ${(e as Error).message}`);
      });
      status = check.status;
      msg = check.message ?? message;
    }
    if (status !== 'SUCCESS' && status !== 'FAILED' && status !== 'REVERSED') {
      this.logger.log(`Disbursement ${reference} still ${status} — nothing to apply`);
      return;
    }
    const res = await this.payoutLedger.applyTransferOutcome(reference, status, { message: msg, confirmed: true, source: 'webhook' });
    if (!res.found) this.logger.warn(`Monnify disbursement event for unknown reference ${reference}`);
  }

  private async handleCollectionResult(params: {
    transactionReference?: string;
    paymentReference?: string;
    amount: number;
    /** What the payer sent, before Monnify's fee. Our own fee is measured on this. */
    grossAmount?: number;
    accountReference?: string;
    /** Destination account number: Lovable resolved the workspace by this, so it is the fallback when the payload has no product reference. */
    accountNumber?: string;
    payerName?: string | null;
    payerBank?: string | null;
    payerAccountNumber?: string | null;
    paidAt?: Date | null;
  }) {
    // 1) A checkout top-up we initiated (WalletTopup keyed by our paymentReference).
    const byOurRef = params.paymentReference
      ? await this.prisma.walletTopup.findUnique({ where: { reference: params.paymentReference } })
      : null;
    if (byOurRef) {
      await this.walletService.recordTopup(byOurRef.workspaceId, {
        reference: byOurRef.reference,
        amount: params.amount,
        payerName: params.payerName,
        payerBank: params.payerBank,
        payerAccountNumber: params.payerAccountNumber,
        paidAt: params.paidAt,
        source: byOurRef.source,
      });
      return;
    }

    // 2) A transfer into a workspace's reserved account (keyed by Monnify's MNFY|... reference).
    if (!params.accountReference && !params.accountNumber) {
      this.logger.warn(`Collection ${params.transactionReference ?? params.paymentReference} matched no top-up and has no account reference`);
      return;
    }
    // 2a) PIF's own subscription billing NUBAN (spec §5.10 #17) → BillingService, not the wallet.
    const billingWs = await this.prisma.workspace.findFirst({
      where: {
        OR: [
          ...(params.accountReference ? [{ billingAccountRef: params.accountReference }] : []),
          ...(params.accountNumber ? [{ billingAccountNumber: params.accountNumber }] : []),
        ],
      },
      select: { id: true },
    });
    if (billingWs) {
      // Resolved lazily: BillingModule imports MonnifyModule, so a static import would be circular.
      const { BillingService } = await import('../billing/billing.service');
      const billing = this.moduleRef.get(BillingService, { strict: false });
      await billing.recordPifPayment(
        billingWs.id,
        params.grossAmount ?? params.amount,
        params.transactionReference ?? params.paymentReference!,
        params.paidAt ?? new Date(),
        null,
      );
      return;
    }

    const workspace = await this.prisma.workspace.findFirst({
      where: {
        OR: [
          ...(params.accountReference ? [{ monnifyReservedAccountRef: params.accountReference }, { id: params.accountReference }, { monnifyAltAccountRefs: { has: params.accountReference } }] : []),
          ...(params.accountNumber ? [{ monnifyReservedAccountNumber: params.accountNumber }, { monnifyAltAccountNumbers: { has: params.accountNumber } }] : []),
        ],
      },
      select: { id: true },
    });
    if (!workspace) {
      // Lovable answered 422 here so Monnify keeps retrying; a silent 200 would drop the money's trail.
      this.logger.error(`Collection for account ${params.accountReference ?? params.accountNumber} matched no workspace`);
      if (!this.isMockMode) throw new UnprocessableEntityException('Destination account is not linked to a workspace');
      return;
    }
    await this.walletService.recordTopup(workspace.id, {
      reference: params.transactionReference ?? params.paymentReference!,
      amount: params.amount,
      payerName: params.payerName,
      payerBank: params.payerBank,
      payerAccountNumber: params.payerAccountNumber,
      paidAt: params.paidAt,
      source: 'WEBHOOK',
    });
  }

  private async simulateCollectionWebhook(reference: string, amount: number) {
    await this.handleCollectionResult({ paymentReference: reference, amount, payerName: 'Mock card payment' });
  }
}
