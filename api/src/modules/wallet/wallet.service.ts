import { BadRequestException, Inject, Injectable, Logger, NotFoundException, forwardRef } from '@nestjs/common';
import { LedgerDirection, LedgerStatus, Prisma, TopupSource, WalletTransactionType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService, AuditActor } from '../platform/audit-log.service';
import { AUDIT_ACTIONS, CurrentUserData, paginate, PaginationDto, runIdempotent } from '../../common';
import { MonnifyRequestError, MonnifyService } from '../monnify/monnify.service';
import { NuvionService } from '../nuvion/nuvion.service';
import { PAYOUT_PROVIDER_KEY, PayoutProvider, isOwnWallet, nuvionTakenMessage, otherNuvionCompanies, payoutProviderOf, providerLabel } from '../nuvion/payout-provider';
import { readSettlement } from './settlement-status';
import { NotificationsService } from '../notifications/notifications.service';
import { LinkReservedAccountDto, ProvisionReservedAccountDto, RenameReservedAccountDto, TopUpDto, WalletLedgerQueryDto } from './dto';
import { RESERVED_WINDOW_MS, lineSafety, outstandingOf, round2, toNum } from './payout-math';

type Db = Prisma.TransactionClient | PrismaService;

/** Top-ups younger than this are watched for settlement. */
const SETTLEMENT_WATCH_MS = 3 * 24 * 60 * 60 * 1000;

/** How long the live payout wallet figure is reused for display. Payment checks always read it fresh. */
const LIVE_DISPLAY_TTL_MS = 30_000;

export interface WalletBalance {
  workspaceId: string;
  /** Spec §8: confirmed credits − (completed + in-flight debits). */
  balance: number;
  /** What a disbursement can use right now (= balance, never below 0). */
  readyToSend: number;
  /** Credits seen but not yet confirmed. */
  clearing: number;
  confirmedCredits: number;
  completedDebits: number;
  inFlightDebits: number;
}

export interface RecordTopupParams {
  reference: string;
  amount: number;
  payerName?: string | null;
  payerBank?: string | null;
  payerAccountNumber?: string | null;
  paidAt?: Date | null;
  source: TopupSource;
}

/** Postgres advisory lock that serialises every wallet mutation of one workspace. */
export async function lockWallet(tx: Prisma.TransactionClient, workspaceId: string) {
  await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtext(${`wallet:${workspaceId}`}))`;
}

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    @Inject(forwardRef(() => MonnifyService))
    private readonly monnifyService: MonnifyService,
    private readonly notifications: NotificationsService,
    private readonly nuvion: NuvionService,
  ) {}

  // ─── Balance ──────────────────────────────────────────────────────────────

  async computeBalance(db: Db, workspaceId: string): Promise<WalletBalance> {
    const groups = await db.walletLedgerEntry.groupBy({
      by: ['direction', 'status'],
      where: { workspaceId, provider: 'monnify' },
      _sum: { amount: true },
    });
    const sum = (direction: LedgerDirection, status: LedgerStatus) =>
      Math.abs(toNum(groups.find((g) => g.direction === direction && g.status === status)?._sum.amount));
    const confirmedCredits = round2(sum('IN', 'COMPLETED'));
    const clearing = round2(sum('IN', 'PENDING'));
    const completedDebits = round2(sum('OUT', 'COMPLETED'));
    const inFlightDebits = round2(sum('OUT', 'PENDING'));
    const balance = round2(confirmedCredits - completedDebits - inFlightDebits);
    return {
      workspaceId,
      balance,
      readyToSend: Math.max(0, balance),
      clearing,
      confirmedCredits,
      completedDebits,
      inFlightDebits,
    };
  }

  getBalance(workspaceId: string) {
    return this.computeBalance(this.prisma, workspaceId);
  }

  /** Money already promised to transfers still in flight from one wallet: the platform's is shared by every workspace, a company's own is not. */
  async reservedInFlight(db: Db, workspaceId: string, provider: PayoutProvider = 'monnify') {
    const sum = await db.batchItemPayout.aggregate({
      where: { provider, ...(isOwnWallet(provider) && { workspaceId }), status: { in: ['PENDING', 'PROCESSING'] }, createdAt: { gte: new Date(Date.now() - RESERVED_WINDOW_MS) } },
      _sum: { amount: true },
    });
    return toNum(sum._sum.amount);
  }

  payoutWalletBalance(workspaceId: string, provider: PayoutProvider) {
    if (provider === 'nuvion') return this.nuvion.getWalletBalance(workspaceId);
    return provider === 'monnify_own' ? this.monnifyService.companyWalletBalance(workspaceId) : this.monnifyService.getWalletBalance();
  }

  private readonly liveDisplay = new Map<string, { at: number; value: Promise<{ available: number | null }> }>();

  /**
   * The balance as shown to people: "ready to send" is only what is on the ledger and also in the
   * payout wallet. `awaitingWallet` is the rest. An unreadable wallet leaves the ledger figure.
   */
  async getDisplayBalance(workspaceId: string) {
    const payoutProvider = await payoutProviderOf(this.prisma, workspaceId);
    const own = isOwnWallet(payoutProvider);
    const walletKey = own ? `${payoutProvider}:${workspaceId}` : payoutProvider;
    let cached = this.liveDisplay.get(walletKey);
    if (!cached || Date.now() - cached.at >= LIVE_DISPLAY_TTL_MS) {
      cached = { at: Date.now(), value: this.payoutWalletBalance(workspaceId, payoutProvider) };
      this.liveDisplay.set(walletKey, cached);
    }
    const [balance, live] = await Promise.all([this.computeBalance(this.prisma, workspaceId), cached.value]);
    // A company's own wallet is its members' to see; the shared platform wallet stays hidden.
    const shown = { ...balance, payoutProvider, providerBalance: own ? live.available : null };
    if (own) {
      // What can be sent is what that wallet holds. `balance` stays the money held for the company by the platform.
      const readyToSend = live.available === null ? 0 : Math.max(0, round2(live.available - (await this.reservedInFlight(this.prisma, workspaceId, payoutProvider))));
      return { ...shown, readyToSend, clearing: 0, awaitingWallet: 0 };
    }
    if (live.available === null) return { ...shown, awaitingWallet: 0 };
    const inWallet = Math.max(0, round2(live.available - (await this.reservedInFlight(this.prisma, workspaceId, 'monnify'))));
    const readyToSend = Math.min(balance.readyToSend, inWallet);
    return { ...shown, readyToSend, awaitingWallet: round2(balance.readyToSend - readyToSend) };
  }

  // ─── Payout wallet switch (super admin) ───────────────────────────────────

  async getPayoutWallets(workspaceId: string) {
    const [workspace, active, monnify, nuvion, configured, own, sharedAccountId, updates] = await Promise.all([
      this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { name: true } }),
      payoutProviderOf(this.prisma, workspaceId),
      this.monnifyService.getWalletBalance(),
      this.nuvion.getWalletBalance(workspaceId),
      this.nuvion.configured(workspaceId),
      this.prisma.nuvionConnection.findUnique({ where: { workspaceId }, select: { accountId: true } }),
      this.nuvion.sharedAccountId(),
      this.nuvion.webhookState(workspaceId),
    ]);
    const [ownMonnify, connection] = await Promise.all([
      this.monnifyService.companyWalletBalance(workspaceId),
      this.prisma.monnifyConnection.findUnique({ where: { workspaceId }, select: { sourceAccountNumber: true } }),
    ]);
    const usedBy = await otherNuvionCompanies(this.prisma, workspaceId, sharedAccountId);
    return {
      company: workspace.name,
      active,
      monnify,
      nuvion: { ...nuvion, configured, usedBy, ownKey: !!own, accountEnding: own?.accountId.slice(-6) ?? null, updates },
      monnify_own: {
        ...(connection ? ownMonnify : { available: null, reason: null }),
        configured: !!connection,
        accountNumber: connection?.sourceAccountNumber ?? null,
        webhookPath: `/api/v1/monnify/webhook/${workspaceId}`,
      },
    };
  }

  /** Stores the keys of a company's own Monnify account, once they are shown to read its wallet. */
  async connectMonnify(workspaceId: string, actor: CurrentUserData, dto: { apiKey: string; secretKey: string; accountNumber: string }) {
    const account = { apiKey: dto.apiKey.trim(), secretKey: dto.secretKey.trim(), sourceAccountNumber: dto.accountNumber.trim() };
    if (this.monnifyService.isPlatformAccount(account.apiKey, account.sourceAccountNumber)) {
      throw new BadRequestException("Those are Paid in Full's own details. Enter the company's Monnify keys and wallet account number.");
    }
    const data = {
      apiKeyEnc: this.monnifyService.encrypt(account.apiKey),
      secretKeyEnc: this.monnifyService.encrypt(account.secretKey),
      sourceAccountNumber: account.sourceAccountNumber,
      updatedById: actor.id,
    };
    const check = await this.monnifyService.getWalletBalance(account);
    if (check.reason) throw new BadRequestException(`Monnify would not show this wallet, so nothing was saved: ${check.reason}`);

    await this.prisma.$transaction(async (tx) => {
      await lockWallet(tx, workspaceId);
      // Two companies must not pay from one wallet: its balance is the only limit on each.
      const other = await tx.monnifyConnection.findUnique({ where: { sourceAccountNumber: account.sourceAccountNumber }, select: { workspaceId: true } });
      if (other && other.workspaceId !== workspaceId) throw new BadRequestException('Another company already uses this wallet account');
      const current = await tx.monnifyConnection.findUnique({ where: { workspaceId }, select: { sourceAccountNumber: true } });
      if (current && current.sourceAccountNumber !== account.sourceAccountNumber) await this.assertNoOpenPayments(tx, workspaceId, 'monnify_own');
      await tx.monnifyConnection.upsert({ where: { workspaceId }, create: { workspaceId, ...data }, update: data });
      await this.audit.recordTx(tx, workspaceId, actor, AUDIT_ACTIONS.CONFIG_UPDATED, 'monnify_keys', { accountNumber: account.sourceAccountNumber });
    });
    this.liveDisplay.delete(`monnify_own:${workspaceId}`);
    return this.getPayoutWallets(workspaceId);
  }

  async disconnectMonnify(workspaceId: string, actor: CurrentUserData) {
    await this.prisma.$transaction(async (tx) => {
      await lockWallet(tx, workspaceId);
      if ((await payoutProviderOf(tx, workspaceId)) === 'monnify_own') {
        throw new BadRequestException('Payments go out from this account. Switch the payout wallet first.');
      }
      await this.assertNoOpenPayments(tx, workspaceId, 'monnify_own');
      await tx.monnifyConnection.deleteMany({ where: { workspaceId } });
      await this.audit.recordTx(tx, workspaceId, actor, AUDIT_ACTIONS.CONFIG_UPDATED, 'monnify_keys', { removed: true });
    });
    this.liveDisplay.delete(`monnify_own:${workspaceId}`);
    return this.getPayoutWallets(workspaceId);
  }

  /** Stores a company's own Nuvion key and registers its webhook. A webhook problem is reported, not fatal. */
  async connectNuvion(workspaceId: string, actor: CurrentUserData, dto: { apiKey: string; accountId?: string }, webhookBase: string) {
    const apiKey = dto.apiKey.trim();
    const apiKeyEnc = this.nuvion.encrypt(apiKey);
    const accountId = await this.nuvion.verifyKey(apiKey, dto.accountId?.trim() || undefined);
    const sharedAccountId = await this.nuvion.sharedAccountId();
    const others = await this.prisma.nuvionConnection.findMany({
      where: { accountId, workspaceId: { not: workspaceId } },
      select: { workspace: { select: { name: true } } },
    });
    if (others.length) throw new BadRequestException(nuvionTakenMessage(others.map((o) => o.workspace.name)));
    if (accountId === sharedAccountId) {
      // The server key's account may already belong to a company that has no key of its own.
      const users = await otherNuvionCompanies(this.prisma, workspaceId, sharedAccountId);
      if (users.length) throw new BadRequestException(nuvionTakenMessage(users));
    }
    await this.assertKeyChangeSafe(this.prisma, workspaceId, accountId, sharedAccountId);

    let webhook: { id: string; secret: string } | null = null;
    let warning: string | null = null;
    const url = `${webhookBase}/api/v1/nuvion/webhook/${workspaceId}`;
    if (!this.nuvion.mockMode) {
      try {
        webhook = await this.nuvion.registerWebhook(apiKey, url);
      } catch (error) {
        warning = `The key was saved, but payment updates could not be turned on: ${(error as Error).message}`;
      }
    }
    await this.nuvion.deleteWebhook(workspaceId); // the one being replaced

    const data = {
      apiKeyEnc,
      accountId,
      webhookId: webhook?.id ?? null,
      webhookSecretEnc: webhook ? this.nuvion.encrypt(webhook.secret) : null,
      updatedById: actor.id,
    };
    await this.prisma.$transaction(async (tx) => {
      await lockWallet(tx, workspaceId);
      await this.assertKeyChangeSafe(tx, workspaceId, accountId, sharedAccountId);
      await tx.nuvionConnection.upsert({ where: { workspaceId }, create: { workspaceId, ...data }, update: data });
      await tx.nuvionRecipient.deleteMany({ where: { owner: workspaceId } });
      await this.audit.recordTx(tx, workspaceId, actor, AUDIT_ACTIONS.CONFIG_UPDATED, 'nuvion_api_key', { accountId, updates: !!webhook });
    });
    this.nuvion.forget(workspaceId);
    this.liveDisplay.delete(`nuvion:${workspaceId}`);
    return { ...(await this.getPayoutWallets(workspaceId)), warning };
  }

  async disconnectNuvion(workspaceId: string, actor: CurrentUserData) {
    await this.assertNoOpenNuvionPayments(this.prisma, workspaceId);
    await this.nuvion.deleteWebhook(workspaceId);
    await this.prisma.$transaction(async (tx) => {
      await lockWallet(tx, workspaceId);
      await this.assertNoOpenNuvionPayments(tx, workspaceId);
      await tx.nuvionConnection.deleteMany({ where: { workspaceId } });
      await tx.nuvionRecipient.deleteMany({ where: { owner: workspaceId } });
      await this.audit.recordTx(tx, workspaceId, actor, AUDIT_ACTIONS.CONFIG_UPDATED, 'nuvion_api_key', { removed: true });
    });
    this.nuvion.forget(workspaceId);
    this.liveDisplay.delete(`nuvion:${workspaceId}`);
    return this.getPayoutWallets(workspaceId);
  }

  /** A key for the account already in use can still see its unconfirmed transfers; any other cannot. */
  private async assertKeyChangeSafe(db: Db, workspaceId: string, accountId: string, sharedAccountId: string | null) {
    const own = await db.nuvionConnection.findUnique({ where: { workspaceId }, select: { accountId: true } });
    if ((own?.accountId ?? sharedAccountId) !== accountId) await this.assertNoOpenNuvionPayments(db, workspaceId);
  }

  /** Under another key an unconfirmed transfer would look like it never existed, and could be paid twice. */
  private assertNoOpenNuvionPayments(db: Db, workspaceId: string) {
    return this.assertNoOpenPayments(db, workspaceId, 'nuvion');
  }

  private async assertNoOpenPayments(db: Db, workspaceId: string, provider: PayoutProvider) {
    const open = await db.batchItemPayout.count({
      where: { workspaceId, provider, OR: [{ status: { in: ['PENDING', 'PROCESSING'] } }, { status: 'FAILED', statusCheckedAt: null }] },
    });
    if (open > 0) {
      throw new BadRequestException(`${open} ${providerLabel(provider)} payment${open === 1 ? ' is' : 's are'} still unconfirmed. Resolve them before changing the key.`);
    }
  }

  async setPayoutProvider(workspaceId: string, actor: CurrentUserData, provider: PayoutProvider) {
    if (provider === 'nuvion' && !(await this.nuvion.configured(workspaceId))) {
      throw new BadRequestException('Add a Nuvion API key for this company first');
    }
    if (provider === 'monnify_own' && !(await this.monnifyService.companyAccount(workspaceId))) {
      throw new BadRequestException("Save this company's Monnify keys first");
    }
    const sharedAccountId = provider === 'nuvion' ? await this.nuvion.sharedAccountId() : null;
    await this.prisma.$transaction(async (tx) => {
      // Same lock as payout planning, so a switch cannot land in the middle of a disbursement.
      await lockWallet(tx, workspaceId);
      const previous = await payoutProviderOf(tx, workspaceId);
      if (previous === provider) return;
      if (provider === 'nuvion') {
        // Two companies being switched at once must not both get the wallet.
        await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtext('payout-wallet'))`;
        const others = await otherNuvionCompanies(tx, workspaceId, sharedAccountId);
        if (others.length) throw new BadRequestException(nuvionTakenMessage(others));
      }
      const open = await tx.batchItemPayout.count({ where: { workspaceId, status: { in: ['PENDING', 'PROCESSING'] } } });
      if (open > 0) {
        throw new BadRequestException(`${open} payment${open === 1 ? ' is' : 's are'} still awaiting confirmation. Resolve them before switching wallets.`);
      }
      await tx.appConfig.upsert({
        where: { workspaceId_key: { workspaceId, key: PAYOUT_PROVIDER_KEY } },
        create: { workspaceId, key: PAYOUT_PROVIDER_KEY, value: provider, updatedById: actor.id },
        update: { value: provider, updatedById: actor.id },
      });
      await this.audit.recordTx(tx, workspaceId, actor, AUDIT_ACTIONS.CONFIG_UPDATED, PAYOUT_PROVIDER_KEY, { from: previous, to: provider });
    });
    return this.getPayoutWallets(workspaceId);
  }

  /** Wallet Health card + header pill (spec §5.10.15). */
  async getSummary(workspaceId: string) {
    const [balance, workspace, inflows] = await Promise.all([
      this.getDisplayBalance(workspaceId),
      this.prisma.workspace.findUnique({ where: { id: workspaceId } }),
      this.prisma.walletLedgerEntry.aggregate({
        where: { workspaceId, direction: 'IN', status: 'COMPLETED', postedAt: { gte: new Date(Date.now() - 86_400_000) } },
        _sum: { amount: true },
        _count: true,
      }),
    ]);

    // Money needed to clear everything currently payable in open batches.
    const items = await this.prisma.batchItem.findMany({
      where: { batch: { workspaceId, payoutStatus: { not: 'CANCELLED' } }, payoutStatus: { notIn: ['CANCELLED', 'SUCCESS'] } },
      include: { payouts: true },
    });
    const needed = round2(
      items.filter((i) => lineSafety(i).selectable).reduce((s, i) => s + outstandingOf(i.total, i.paidAmount), 0),
    );

    let status: 'HEALTHY' | 'ATTENTION' | 'ACTION_NEEDED';
    let message: string;
    if (isOwnWallet(balance.payoutProvider)) {
      const label = providerLabel(balance.payoutProvider);
      const short = round2(needed - balance.readyToSend);
      if (balance.providerBalance === null) {
        status = 'ATTENTION';
        message = `The ${label} balance can't be read right now.`;
      } else if (short <= 0) {
        status = 'HEALTHY';
        message = needed > 0 ? `Enough in ${label} to pay every open batch.` : 'Nothing waiting to be paid.';
      } else {
        status = balance.readyToSend >= needed * 0.5 ? 'ATTENTION' : 'ACTION_NEEDED';
        message = `Add money to the ${label} account: ₦${short.toLocaleString()} short of paying every open batch.`;
      }
    } else if (balance.balance < 0) {
      status = 'ACTION_NEEDED';
      message = 'Ledger shows more going out than came in — reconcile top-ups now.';
    } else if (balance.awaitingWallet > 0 && needed <= balance.balance && needed > balance.readyToSend) {
      // The workspace has the money on its records; topping up is not the answer.
      status = 'ATTENTION';
      message = `₦${balance.awaitingWallet.toLocaleString()} of your balance has not reached the payout wallet yet. Recent top-ups can take a while to clear.`;
    } else if (needed <= balance.readyToSend) {
      status = 'HEALTHY';
      message = needed > 0 ? 'Enough to pay every open batch.' : 'Nothing waiting to be paid.';
    } else if (balance.readyToSend >= needed * 0.5) {
      status = 'ATTENTION';
      message = `₦${round2(needed - balance.readyToSend).toLocaleString()} short of paying every open batch.`;
    } else {
      status = 'ACTION_NEEDED';
      message = `Top up: ₦${round2(needed - balance.readyToSend).toLocaleString()} short of paying every open batch.`;
    }

    return {
      ...balance,
      health: { status, label: { HEALTHY: 'Healthy', ATTENTION: 'Attention', ACTION_NEEDED: 'Action needed' }[status], message, needed },
      inflows24h: { amount: round2(toNum(inflows._sum.amount)), count: inflows._count },
      account: this.accountOf(workspace),
      mockMode: this.monnifyService.mockMode,
    };
  }

  private accountOf(workspace: { monnifyReservedAccountNumber: string | null; monnifyReservedAccountName: string | null; monnifyReservedAccountBank: string | null; monnifyReservedAccountRef: string | null; monnifyContractCode: string | null } | null) {
    if (!workspace?.monnifyReservedAccountNumber) return null;
    return {
      accountNumber: workspace.monnifyReservedAccountNumber,
      accountName: workspace.monnifyReservedAccountName,
      bankName: workspace.monnifyReservedAccountBank,
      accountReference: workspace.monnifyReservedAccountRef,
      contractCode: workspace.monnifyContractCode,
    };
  }

  async listLedger(workspaceId: string, filter: WalletLedgerQueryDto) {
    const { page = 1, limit = 20, type, direction, status, startDate, endDate } = filter;
    const where: Prisma.WalletLedgerEntryWhereInput = {
      workspaceId,
      ...(type && { type }),
      ...(direction && { direction }),
      ...(status && { status }),
      ...((startDate || endDate) && {
        postedAt: { ...(startDate && { gte: startDate }), ...(endDate && { lte: endDate }) },
      }),
    };
    const [entries, total] = await Promise.all([
      this.prisma.walletLedgerEntry.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { postedAt: 'desc' },
        include: { batch: { select: { batchRef: true } } },
      }),
      this.prisma.walletLedgerEntry.count({ where }),
    ]);
    const actorIds = [...new Set(entries.map((e) => e.actorUserId).filter((x): x is string => !!x))];
    const actors = actorIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, displayName: true, firstName: true, lastName: true, email: true } })
      : [];
    const nameOf = new Map(actors.map((a) => [a.id, a.displayName || `${a.firstName} ${a.lastName}`.trim() || a.email]));
    return paginate(
      entries.map((e) => ({ ...e, actorName: e.actorUserId ? nameOf.get(e.actorUserId) ?? null : null })),
      total,
      page,
      limit,
    );
  }

  /** Top-Up History (spec §5.10.16): When, Payer, Reference, Amount, Source. */
  async listTopups(workspaceId: string, pagination: PaginationDto) {
    const { page = 1, limit = 20 } = pagination;
    const where: Prisma.WalletTopupWhereInput = { workspaceId, status: 'SUCCESS' };
    const [rows, total] = await Promise.all([
      this.prisma.walletTopup.findMany({ where, skip: (page - 1) * limit, take: limit, orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }] }),
      this.prisma.walletTopup.count({ where }),
    ]);
    return paginate(rows, total, page, limit);
  }

  // ─── Ledger writes ────────────────────────────────────────────────────────

  /**
   * The only writer of WalletLedgerEntry rows. Caller must hold lockWallet() in `tx` so the
   * balanceBefore/After snapshot is consistent. `amount` is unsigned; direction sets the sign.
   */
  async postEntry(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    entry: {
      direction: LedgerDirection;
      status: LedgerStatus;
      amount: number;
      type: WalletTransactionType;
      reference?: string | null;
      sourceType?: string;
      sourceId?: string;
      batchId?: string | null;
      description?: string;
      actorUserId?: string | null;
      provider?: PayoutProvider;
    },
  ) {
    const provider = entry.provider ?? 'monnify';
    // A running balance only means something for the money the balance counts.
    const before = provider === 'monnify' ? (await this.computeBalance(tx, workspaceId)).balance : null;
    const signed = entry.direction === 'IN' ? Math.abs(entry.amount) : -Math.abs(entry.amount);
    const counts = (entry.direction === 'IN' && entry.status === 'COMPLETED') || (entry.direction === 'OUT' && entry.status !== 'FAILED' && entry.status !== 'REVERSED');
    return tx.walletLedgerEntry.create({
      data: {
        workspaceId,
        type: entry.type,
        direction: entry.direction,
        status: entry.status,
        amount: round2(signed),
        provider,
        balanceBefore: before,
        balanceAfter: before === null ? null : counts ? round2(before + signed) : before,
        reference: entry.reference ?? undefined,
        sourceType: entry.sourceType,
        sourceId: entry.sourceId,
        batchId: entry.batchId ?? undefined,
        description: entry.description,
        actorUserId: entry.actorUserId ?? undefined,
      },
    });
  }

  /**
   * Records a confirmed credit into the workspace wallet (webhook, reconciliation, card top-up).
   * Idempotent on `reference`: a duplicate webhook or a re-run of "Reconcile top-ups" is a no-op.
   */
  async recordTopup(workspaceId: string, params: RecordTopupParams): Promise<{ created: boolean; topupId: string }> {
    if (!params.reference || !(params.amount > 0)) throw new BadRequestException('Top-up needs a reference and a positive amount');
    const result: { created: boolean; topupId: string } = await this.prisma.$transaction(async (tx) => {
      await lockWallet(tx, workspaceId);
      const existing = await tx.walletTopup.findUnique({ where: { reference: params.reference } });
      if (existing && existing.workspaceId !== workspaceId) {
        this.logger.error(`Top-up reference ${params.reference} belongs to another workspace — ignored`);
        return { created: false, topupId: existing.id };
      }
      if (existing?.status === 'SUCCESS') return { created: false, topupId: existing.id };

      const paidAt = params.paidAt ?? new Date();
      const topup = existing
        ? await tx.walletTopup.update({
            where: { id: existing.id },
            data: {
              status: 'SUCCESS',
              amount: params.amount,
              paidAt,
              completedAt: new Date(),
              payerName: params.payerName ?? existing.payerName,
              payerBank: params.payerBank ?? existing.payerBank,
              payerAccountNumber: params.payerAccountNumber ?? existing.payerAccountNumber,
            },
          })
        : await tx.walletTopup.create({
            data: {
              workspaceId,
              amount: params.amount,
              reference: params.reference,
              payerName: params.payerName,
              payerBank: params.payerBank,
              payerAccountNumber: params.payerAccountNumber,
              source: params.source,
              status: 'SUCCESS',
              paidAt,
              completedAt: new Date(),
            },
          });

      await this.postEntry(tx, workspaceId, {
        direction: 'IN',
        status: 'COMPLETED',
        amount: params.amount,
        type: 'TOPUP',
        reference: params.reference,
        sourceType: 'topup',
        sourceId: topup.id,
        description: `Top-up${params.payerName ? ` from ${params.payerName}` : ''}${params.source === 'MANUAL_RECONCILIATION' ? ' (reconciled)' : ''}`,
      });

      // Funding waits are left to the sweep: a top-up can be on the ledger before it reaches the payout wallet.
      return { created: true, topupId: topup.id };
    });

    // Lovable pushed "Wallet top-up" to the whole workspace on every live credit (not on back-fills).
    if (result.created && params.source !== 'MANUAL_RECONCILIATION') await this.notifyTopup(workspaceId, params);

    if (result.created) {
      await this.audit.record(workspaceId, null, AUDIT_ACTIONS.WALLET_TOPUP_RECEIVED, params.reference, {
        amount: params.amount,
        payerName: params.payerName,
        source: params.source,
      });
    }
    return result;
  }

  private async notifyTopup(workspaceId: string, params: RecordTopupParams) {
    try {
      const members = await this.prisma.workspaceMember.findMany({ where: { workspaceId, isActive: true, joinedAt: { not: null } }, select: { userId: true } });
      await this.notifications.notify(workspaceId, 'disbursement_result', {
        title: `Wallet top-up: ₦${Math.round(params.amount).toLocaleString('en-NG')}`,
        body: `From ${params.payerName ?? 'Unknown payer'}`,
        url: '/app',
        recipientUserIds: members.map((m) => m.userId),
      });
    } catch (error) {
      this.logger.warn(`Top-up notification failed: ${(error as Error).message}`);
    }
  }

  /** Lists recent transactions on the reserved account and records any we don't have. Idempotent on the Monnify reference. */
  async syncTopups(workspaceId: string, accountReference: string) {
    const txs = await this.monnifyService.listReservedAccountTransactions(accountReference);
    let added = 0;
    let addedAmount = 0;
    for (const t of txs) {
      if (t.status !== 'PAID' || !(t.amount > 0)) continue;
      const credit = t.settlementAmount ?? t.amount; // net of Monnify fees, like the webhook path
      const res = await this.recordTopup(workspaceId, {
        reference: t.reference,
        amount: credit,
        payerName: t.payerName,
        payerBank: t.payerBank,
        payerAccountNumber: t.payerAccountNumber,
        paidAt: t.paidAt,
        source: 'MANUAL_RECONCILIATION',
      });
      if (res.created) {
        added++;
        addedAmount = round2(addedAmount + credit);
      }
    }
    return { checked: txs.length, added, addedAmount };
  }

  private pollingTopups = false;

  /**
   * Every five minutes (Lovable: monnify-poll): replays reserved-account inflows whose webhook never
   * arrived. Skipped in mock mode, where the listing is synthetic and would credit fake money.
   */
  async pollAllTopups() {
    if (this.monnifyService.mockMode || this.pollingTopups) return { skipped: true as const };
    this.pollingTopups = true;
    const tally = { workspaces: 0, checked: 0, added: 0, addedAmount: 0, errors: 0, skipped: false as const };
    try {
      const workspaces = await this.prisma.workspace.findMany({
        where: { OR: [{ monnifyReservedAccountRef: { not: null } }, { monnifyAltAccountRefs: { isEmpty: false } }], status: { not: 'DEAD' } },
        select: { id: true, monnifyReservedAccountRef: true, monnifyReservedAccountNumber: true, monnifyAltAccountRefs: true },
      });
      for (const w of workspaces) {
        try {
          // The main account plus any earlier ones that still credit this workspace.
          const refs = [...new Set([w.monnifyReservedAccountRef, ...w.monnifyAltAccountRefs].filter((x): x is string => !!x))];
          const r = { checked: 0, added: 0, addedAmount: 0 };
          for (const ref of refs) {
            const one = await this.syncTopups(w.id, ref);
            r.checked += one.checked;
            r.added += one.added;
            r.addedAmount = round2(r.addedAmount + one.addedAmount);
          }
          tally.workspaces++;
          tally.checked += r.checked;
          tally.added += r.added;
          tally.addedAmount = round2(tally.addedAmount + r.addedAmount);
          if (r.added > 0) {
            await this.audit.record(w.id, null, AUDIT_ACTIONS.WALLET_TOPUPS_RECONCILED, w.monnifyReservedAccountNumber, { ...r, source: 'monnify-poll' });
          }
        } catch (error) {
          tally.errors++;
          this.logger.warn(`Top-up poll failed for workspace ${w.id}: ${(error as Error).message}`);
        }
      }
      if (tally.added || tally.errors) this.logger.log(`Top-up poll: ${JSON.stringify(tally)}`);
    } finally {
      this.pollingTopups = false;
    }
    return tally;
  }

  /** Marks WAITING shortfalls FUNDED once the wallet covers them; returns the ones just resolved. */
  private async fundWaits(db: Db, workspaceId: string, readyToSend: number) {
    const waits = await db.payoutFundingWait.findMany({ where: { workspaceId, status: 'WAITING' }, orderBy: { createdAt: 'asc' } });
    const funded: { batchId: string; requiredAmount: number }[] = [];
    for (const wait of waits) {
      if (readyToSend >= toNum(wait.requiredAmount)) {
        await db.payoutFundingWait.update({
          where: { id: wait.id },
          data: { status: 'FUNDED', availableAmount: readyToSend, resolvedAt: new Date(), notifiedAt: new Date() },
        });
        funded.push({ batchId: wait.batchId, requiredAmount: toNum(wait.requiredAmount) });
      }
    }
    return funded;
  }

  private async notifyFunded(workspaceId: string, funded: { batchId: string; requiredAmount: number }[]) {
    const batches = await this.prisma.batch.findMany({ where: { id: { in: funded.map((f) => f.batchId) } }, select: { id: true, batchRef: true } });
    const ref = new Map(batches.map((b) => [b.id, b.batchRef]));
    for (const f of funded) {
      await this.notifications
        .notify(workspaceId, 'disbursement_result', {
          title: `${ref.get(f.batchId) ?? 'Batch'}: wallet funded — ready to pay`,
          body: `Your wallet now covers this batch (₦${f.requiredAmount.toLocaleString('en-NG')}). Open Batches to disburse.`,
          url: `/app?tab=batches&batch=${f.batchId}`,
        })
        .catch((e) => this.logger.warn(`Funding notification failed: ${(e as Error).message}`));
    }
  }

  private checkingSettlements = false;

  /**
   * Watch only: asks Monnify whether recent collections have been settled and records the answer on
   * the top-up. Nothing that decides what can be spent reads these fields yet.
   */
  async checkSettlements() {
    if (this.monnifyService.mockMode || this.checkingSettlements) return { skipped: true as const };
    this.checkingSettlements = true;
    const tally = { checked: 0, settled: 0, errors: 0 };
    try {
      const pending = await this.prisma.walletTopup.findMany({
        where: {
          status: 'SUCCESS',
          settledAt: null,
          reference: { startsWith: 'MNFY|' },
          createdAt: { gte: new Date(Date.now() - SETTLEMENT_WATCH_MS) },
        },
        orderBy: [{ settlementCheckedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
        take: 50,
        select: { id: true, reference: true },
      });
      for (const topup of pending) {
        tally.checked++;
        const now = new Date();
        try {
          const body = await this.monnifyService.getSettlementDetail(topup.reference);
          const { settled, status } = readSettlement(body);
          if (settled) tally.settled++;
          await this.prisma.walletTopup.update({
            where: { id: topup.id },
            data: {
              settlementStatus: status,
              settlementCheckedAt: now,
              ...(settled && { settledAt: now }),
              settlementResponse: JSON.parse(JSON.stringify(body ?? null)) ?? Prisma.JsonNull,
            },
          });
        } catch (error) {
          tally.errors++;
          const message = (error as Error).message;
          await this.prisma.walletTopup.update({
            where: { id: topup.id },
            data: {
              settlementStatus: error instanceof MonnifyRequestError && error.httpStatus === 404 ? 'NOT_FOUND' : 'ERROR',
              settlementCheckedAt: now,
              settlementResponse: { error: message },
            },
          });
          this.logger.warn(`Settlement lookup for ${topup.reference} failed: ${message}`);
        }
      }
      if (tally.checked) this.logger.log(`Settlement watch: ${JSON.stringify(tally)}`);
    } finally {
      this.checkingSettlements = false;
    }
    return tally;
  }

  private sweeping = false;

  /**
   * Funding watcher (port of Lovable's monnify-sweep; every 10 minutes). It moves no money. Per workspace it:
   *  1. compares the ledger's available balance with the live Monnify wallet balance
   *     (ready to pay = min of the two; clearing = ledger money Monnify has not released yet),
   *  2. records the check in wallet_sweeps when anything changed (Lovable wrote a row every run; this keeps
   *     the same history without 144 identical rows a day), `releasedAmount` being how much the live wallet
   *     grew since the previous check,
   *  3. marks WAITING shortfalls FUNDED once ready-to-pay covers them, and tells the team.
   * An unreachable Monnify is recorded as "blocked" and never treated as a zero balance.
   */
  async runSweep() {
    if (this.sweeping) return { skipped: true as const };
    this.sweeping = true;
    try {
      const [wallets, waits] = await Promise.all([
        this.prisma.workspace.findMany({ where: { monnifyReservedAccountNumber: { not: null } }, select: { id: true } }),
        this.prisma.payoutFundingWait.findMany({ where: { status: 'WAITING' }, select: { workspaceId: true }, distinct: ['workspaceId'] }),
      ]);
      const ids = new Set([...wallets.map((w) => w.id), ...waits.map((w) => w.workspaceId)]);
      // The platform wallet is shared, so it is read once per run; companies' own wallets are read each.
      const liveBy = new Map<string, Awaited<ReturnType<MonnifyService['getWalletBalance']>>>();
      const results: Array<{ workspaceId: string; status: string; readyToPay: number; clearing: number; released: number; notified: number }> = [];
      for (const workspaceId of ids) {
        try {
          const provider = await payoutProviderOf(this.prisma, workspaceId);
          const walletKey = isOwnWallet(provider) ? `${provider}:${workspaceId}` : provider;
          const live = liveBy.get(walletKey) ?? (await this.payoutWalletBalance(workspaceId, provider));
          liveBy.set(walletKey, live);
          results.push(await this.sweepWorkspace(workspaceId, live, provider));
        } catch (error) {
          this.logger.warn(`Sweep failed for workspace ${workspaceId}: ${(error as Error).message}`);
        }
      }
      return { skipped: false as const, workspaces: results.length, notified: results.reduce((s, r) => s + r.notified, 0), results };
    } finally {
      this.sweeping = false;
    }
  }

  async sweepWorkspace(workspaceId: string, live: { available: number | null; reason: string | null }, provider: PayoutProvider = 'monnify') {
    const ledgerAvailable = (await this.computeBalance(this.prisma, workspaceId)).balance;
    const liveBalance = live.available;
    // On a company's own wallet only its balance counts, and an unknown balance funds nothing.
    const own = isOwnWallet(provider);
    const readyToPay =
      own ? (liveBalance ?? 0) : liveBalance == null ? ledgerAvailable : Math.max(0, Math.min(ledgerAvailable, liveBalance));
    const clearing = own || liveBalance == null ? 0 : Math.max(0, round2(ledgerAvailable - liveBalance));
    const status = live.reason ? 'blocked' : clearing > 0 ? 'clearing' : 'ok';

    const prev = await this.prisma.walletSweep.findFirst({ where: { workspaceId }, orderBy: { createdAt: 'desc' } });
    const prevLive = prev?.liveWalletBalance == null ? null : toNum(prev.liveWalletBalance);
    const released = liveBalance != null && prevLive != null ? Math.max(0, round2(liveBalance - prevLive)) : 0;
    const changed =
      !prev ||
      prev.status !== status ||
      (prev.reason ?? null) !== (live.reason ?? null) ||
      prevLive !== liveBalance ||
      round2(toNum(prev.ledgerAvailable)) !== round2(ledgerAvailable) ||
      round2(toNum(prev.clearing)) !== clearing;
    if (changed) {
      await this.prisma.walletSweep.create({
        data: {
          workspaceId,
          liveWalletBalance: liveBalance,
          ledgerAvailable,
          clearing,
          releasedAmount: released,
          amount: released,
          status,
          reason: live.reason,
          raw: { readyToPay },
        },
      });
    }

    const funded = await this.prisma.$transaction(async (tx) => {
      await lockWallet(tx, workspaceId);
      return this.fundWaits(tx, workspaceId, readyToPay);
    });
    if (funded.length) await this.notifyFunded(workspaceId, funded);
    return { workspaceId, status, readyToPay, clearing, released, notified: funded.length };
  }

  /**
   * "Reconcile top-ups": back-fills missed webhooks by listing recent transactions on the
   * reserved account and recording any we don't have. Idempotent on the Monnify reference.
   */
  async reconcileTopups(workspaceId: string, actor: AuditActor) {
    const workspace = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!workspace?.monnifyReservedAccountRef) {
      throw new BadRequestException('No wallet account is linked to this workspace yet');
    }
    const { checked, added, addedAmount } = await this.syncTopups(workspaceId, workspace.monnifyReservedAccountRef);
    const txs = { length: checked };
    await this.audit.record(workspaceId, actor, AUDIT_ACTIONS.WALLET_TOPUPS_RECONCILED, workspace.monnifyReservedAccountNumber, {
      checked: txs.length,
      added,
      addedAmount,
    });
    return {
      checked: txs.length,
      added,
      addedAmount,
      message:
        added === 0
          ? `Up to date — checked ${txs.length} recent transactions, nothing missing`
          : `Checked ${txs.length} recent transactions, added ${added} missing top-up${added === 1 ? '' : 's'}`,
    };
  }

  // ─── Reserved account (admin) ─────────────────────────────────────────────

  async provisionAccount(workspaceId: string, actor: AuditActor, dto: ProvisionReservedAccountDto) {
    const workspace = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!workspace) throw new NotFoundException('Workspace not found');
    if (workspace.monnifyReservedAccountNumber) {
      throw new BadRequestException('A wallet account is already linked. Unlink it before provisioning a new one.');
    }
    if (!dto.bvn && !dto.nin) throw new BadRequestException('BVN or NIN is required to provision a reserved account');
    const accountName = dto.accountName?.trim() || workspace.name;
    const created = await this.monnifyService.createReservedAccount({
      accountReference: `PIF-${workspaceId}`,
      accountName,
      currencyCode: dto.currency ?? workspace.currency ?? 'NGN',
      contractCode: dto.contractCode ?? workspace.monnifyContractCode ?? undefined,
      customerName: dto.customerName ?? accountName,
      customerEmail: dto.customerEmail ?? `workspace-${workspaceId}@paidinfull.app`,
      bvn: dto.bvn,
      nin: dto.nin,
    });
    const updated = await this.prisma.workspace.update({
      where: { id: workspaceId },
      data: {
        monnifyReservedAccountNumber: created.accountNumber,
        monnifyReservedAccountName: created.accountName ?? accountName,
        monnifyReservedAccountBank: created.bankName,
        monnifyReservedAccountRef: created.accountReference,
        monnifyAltAccountRefs: workspace.monnifyAltAccountRefs.filter((r) => r !== created.accountReference),
        monnifyAltAccountNumbers: workspace.monnifyAltAccountNumbers.filter((n) => n !== created.accountNumber),
        monnifyContractCode: created.contractCode ?? dto.contractCode ?? workspace.monnifyContractCode,
      },
    });
    await this.audit.record(workspaceId, actor, 'wallet.account_provisioned', created.accountNumber, {
      bank: created.bankName,
      accountReference: created.accountReference,
    });
    return this.accountOf(updated);
  }

  async linkAccount(workspaceId: string, actor: AuditActor, dto: LinkReservedAccountDto) {
    const workspace = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!workspace) throw new NotFoundException('Workspace not found');
    if (workspace.monnifyReservedAccountNumber) {
      throw new BadRequestException('A wallet account is already linked. Unlink it first.');
    }
    const clash = await this.prisma.workspace.findFirst({
      where: { id: { not: workspaceId }, OR: [{ monnifyReservedAccountRef: dto.accountReference }, { monnifyAltAccountRefs: { has: dto.accountReference } }] },
      select: { id: true },
    });
    if (clash) throw new BadRequestException('That reserved account is already linked to another workspace');

    const found = await this.monnifyService.getReservedAccount(dto.accountReference);
    if (!found) throw new BadRequestException('Monnify has no reserved account with that reference');
    const account = dto.accountNumber ? found.accounts.find((a) => a.accountNumber === dto.accountNumber) : found.accounts[0];
    if (!account) {
      throw new BadRequestException('That account number does not belong to the reserved account reference given');
    }
    const updated = await this.prisma.workspace.update({
      where: { id: workspaceId },
      data: {
        monnifyReservedAccountNumber: account.accountNumber,
        monnifyReservedAccountName: found.accountName ?? dto.accountName ?? workspace.name,
        monnifyReservedAccountBank: account.bankName ?? dto.bankName ?? null,
        monnifyReservedAccountRef: found.accountReference,
        monnifyAltAccountRefs: workspace.monnifyAltAccountRefs.filter((r) => r !== found.accountReference),
        monnifyAltAccountNumbers: workspace.monnifyAltAccountNumbers.filter((n) => n !== account.accountNumber),
        monnifyContractCode: found.contractCode ?? workspace.monnifyContractCode,
      },
    });
    await this.audit.record(workspaceId, actor, 'wallet.account_linked', account.accountNumber, { accountReference: found.accountReference });
    return this.accountOf(updated);
  }

  /** "Rename to workspace". Local display name only (see comment in MonnifyService). */
  async renameAccount(workspaceId: string, actor: AuditActor, dto: RenameReservedAccountDto) {
    const workspace = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!workspace?.monnifyReservedAccountNumber) throw new BadRequestException('No wallet account is linked');
    const name = dto.accountName?.trim() || workspace.name;
    const updated = await this.prisma.workspace.update({ where: { id: workspaceId }, data: { monnifyReservedAccountName: name } });
    await this.audit.record(workspaceId, actor, 'wallet.account_renamed', workspace.monnifyReservedAccountNumber, {
      from: workspace.monnifyReservedAccountName,
      to: name,
    });
    return this.accountOf(updated);
  }

  async unlinkAccount(workspaceId: string, actor: AuditActor) {
    const workspace = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!workspace?.monnifyReservedAccountNumber) throw new BadRequestException('No wallet account is linked');
    // Keep the old account as an alternate: people still pay saved numbers, and the money must not be orphaned.
    const altRefs = [...new Set([...workspace.monnifyAltAccountRefs, ...(workspace.monnifyReservedAccountRef ? [workspace.monnifyReservedAccountRef] : [])])];
    const altNumbers = [...new Set([...workspace.monnifyAltAccountNumbers, workspace.monnifyReservedAccountNumber])];
    await this.prisma.workspace.update({
      where: { id: workspaceId },
      data: {
        monnifyAltAccountRefs: altRefs,
        monnifyAltAccountNumbers: altNumbers,
        monnifyReservedAccountNumber: null,
        monnifyReservedAccountName: null,
        monnifyReservedAccountBank: null,
        monnifyReservedAccountRef: null,
      },
    });
    await this.audit.record(workspaceId, actor, 'wallet.account_unlinked', workspace.monnifyReservedAccountNumber, {
      accountReference: workspace.monnifyReservedAccountRef,
    });
    return { unlinked: true };
  }

  // ─── Card / checkout top-up ───────────────────────────────────────────────

  /**
   * Creates a PENDING WalletTopup and a Monnify checkout. The wallet is only credited when the
   * collection webhook (or reconciliation) confirms it, through recordTopup().
   */
  async topUp(workspaceId: string, dto: TopUpDto) {
    const topup = await runIdempotent(this.prisma, workspaceId, 'WALLET_TOPUP', dto.clientRequestId, async (tx) => {
      const reference = `PIF-TOPUP-${workspaceId.slice(0, 8)}-${Date.now()}`;
      return tx.walletTopup.create({
        data: { workspaceId, amount: dto.amount, reference, source: 'CARD', status: 'PENDING' },
      });
    });

    try {
      const init = await this.monnifyService.initializeTransaction({
        amount: toNum(topup.amount),
        reference: topup.reference,
        customerEmail: `workspace-${workspaceId}@paidinfull.app`,
        customerName: `Workspace ${workspaceId}`,
        redirectUrl: dto.redirectUrl,
      });
      return { ...topup, checkoutUrl: init.checkoutUrl };
    } catch (error) {
      return { ...topup, checkoutUrl: undefined, initError: error instanceof Error ? error.message : 'unknown error' };
    }
  }
}
