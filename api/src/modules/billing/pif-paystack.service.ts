import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { Prisma, WorkspaceStatus } from '@prisma/client';
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email';
import { BillingService } from './billing.service';
import { isCardRenewalDue, pifMonthlyPrice } from './pif-billing';

/** Marks a Paystack transaction as Paid in Full's own fee. */
const FEE_TYPE = 'pif_fee';
/** At most one automatic attempt per this long, so a declined card is retried every other day. */
const RETRY_GAP_MS = 44 * 60 * 60 * 1000;

interface PaystackTransaction {
  status?: string;
  reference?: string;
  amount?: number;
  currency?: string;
  paid_at?: string | null;
  paused?: boolean;
  metadata?: unknown;
  customer?: { email?: string };
  authorization?: { authorization_code?: string; reusable?: boolean; last4?: string; card_type?: string };
}

interface PaystackReply<T> {
  httpStatus: number;
  ok: boolean;
  message?: string;
  data?: T;
}

interface FeeMetadata {
  type?: string;
  workspace_id?: string;
  amount?: number;
  save_card?: boolean | string;
}

function feeMetadata(raw: unknown): FeeMetadata {
  if (typeof raw !== 'string') return (raw ?? {}) as FeeMetadata;
  try {
    return (JSON.parse(raw) ?? {}) as FeeMetadata;
  } catch {
    return {};
  }
}

/**
 * Collects Paid in Full's own monthly fee through Paystack: hosted checkout (card or bank transfer), an
 * optional saved card for automatic renewal, and a signed webhook. Every paid transaction ends in
 * BillingService.recordPifPayment(), which is idempotent on the reference. Client money stays on Monnify.
 */
@Injectable()
export class PifPaystackService {
  private readonly logger = new Logger(PifPaystackService.name);

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private billing: BillingService,
    private email: EmailService,
  ) {}

  private get secretKey(): string {
    return this.config.get<string>('paystack.secretKey') ?? '';
  }

  private async paystack<T>(path: string, body?: unknown): Promise<PaystackReply<T>> {
    if (!this.secretKey) throw new ServiceUnavailableException('Card payment is not set up yet.');
    const res = await fetch(`${this.config.get<string>('paystack.baseUrl')}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${this.secretKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => ({}))) as { status?: boolean; message?: string; data?: T };
    return { httpStatus: res.status, ok: res.ok && json.status === true, message: json.message, data: json.data };
  }

  private async workspace(workspaceId: string) {
    const ws = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      include: { pifCard: true, subscription: { include: { billingPlan: true } } },
    });
    if (!ws) throw new NotFoundException('Workspace not found');
    const price = pifMonthlyPrice(
      ws.monthlyAmount == null ? null : Number(ws.monthlyAmount),
      ws.subscription ? Number(ws.subscription.billingPlan.priceMonthly) : null,
    );
    const blocked = ws.isGrandfathered || ws.status === WorkspaceStatus.DEAD || ws.status === WorkspaceStatus.SUSPENDED;
    return { ws, price, payable: !!this.secretKey && !blocked && price !== null };
  }

  async status(workspaceId: string) {
    const { ws, price, payable } = await this.workspace(workspaceId);
    const card = ws.pifCard;
    return {
      available: payable,
      amount: price,
      card: card?.authorizationCode ? { brand: card.cardBrand, last4: card.cardLast4 } : null,
      autoRenew: !!card?.authorizationCode && card.autoRenew,
    };
  }

  async checkout(workspaceId: string, email: string, autoRenew: boolean) {
    // A renewal that is still unconfirmed could be charged on top of this payment.
    if (!(await this.resolvePending(workspaceId))) {
      throw new BadRequestException('A card payment is still being confirmed. Please try again shortly.');
    }
    const { price, payable } = await this.workspace(workspaceId);
    if (!payable || price === null) {
      throw new BadRequestException('Card payment is not available for this workspace. Please contact us.');
    }
    const frontend = this.config.get<string>('email.frontendUrl');
    const reply = await this.paystack<{ authorization_url: string; reference: string }>('/transaction/initialize', {
      email,
      amount: Math.round(price * 100),
      currency: 'NGN',
      reference: `PIF-${workspaceId.slice(0, 8)}-${randomUUID().slice(0, 12)}`,
      callback_url: `${frontend}/app/settings?pif_payment=1`,
      // A bank transfer cannot be charged again, so automatic renewal means paying by card.
      channels: autoRenew ? ['card'] : ['card', 'bank_transfer'],
      metadata: { type: FEE_TYPE, workspace_id: workspaceId, amount: price, save_card: autoRenew },
    });
    if (!reply.ok || !reply.data) throw new BadRequestException(reply.message || 'Could not start the payment');
    return { paymentUrl: reply.data.authorization_url, reference: reply.data.reference };
  }

  /** Called when the customer returns from checkout, in case the webhook is slow or lost. */
  async verify(workspaceId: string, reference: string) {
    const reply = await this.paystack<PaystackTransaction>(`/transaction/verify/${encodeURIComponent(reference)}`);
    if (!reply.ok || !reply.data) throw new BadRequestException('Payment could not be verified');
    if (feeMetadata(reply.data.metadata).workspace_id !== workspaceId) {
      throw new BadRequestException('Payment does not belong to this workspace');
    }
    return { paid: await this.settle(reply.data) };
  }

  async setAutoRenew(workspaceId: string, enabled: boolean) {
    const card = await this.prisma.pifCard.findUnique({ where: { workspaceId } });
    if (!card?.authorizationCode) throw new BadRequestException('No saved card. Pay by card with automatic renewal ticked first.');
    await this.prisma.pifCard.update({ where: { workspaceId }, data: { autoRenew: enabled } });
    return this.status(workspaceId);
  }

  async removeCard(workspaceId: string) {
    await this.prisma.pifCard.updateMany({
      where: { workspaceId },
      data: { authorizationCode: null, email: null, cardLast4: null, cardBrand: null, autoRenew: false },
    });
    return this.status(workspaceId);
  }

  async handleWebhook(rawBody: Buffer | undefined, signature: string | undefined) {
    if (!this.secretKey || !rawBody || !signature) throw new BadRequestException('Invalid signature');
    const expected = createHmac('sha512', this.secretKey).update(rawBody).digest();
    const given = Buffer.from(signature, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new BadRequestException('Invalid signature');
    }
    const { event, data } = JSON.parse(rawBody.toString()) as { event?: string; data?: PaystackTransaction };
    // Anything thrown here answers non-2xx, so Paystack delivers it again.
    if (event === 'charge.success' && data) await this.settle({ ...data, status: 'success' });
    return { received: true };
  }

  /** Applies one successful fee transaction. Safe to call any number of times for the same reference. */
  private async settle(tx: PaystackTransaction): Promise<boolean> {
    const meta = feeMetadata(tx.metadata);
    const workspaceId = meta.workspace_id;
    const reference = tx.reference;
    if (tx.status !== 'success' || meta.type !== FEE_TYPE || !workspaceId || !reference) return false;
    if (tx.currency && tx.currency !== 'NGN') {
      this.logger.error(`Fee payment ${reference} arrived in ${tx.currency}; not applied`);
      return false;
    }
    const amount = Number(tx.amount ?? 0) / 100;
    const seen = await this.prisma.billingPayment.findUnique({ where: { monnifyReference: reference } });

    const auth = tx.authorization;
    const wantsCard = meta.save_card === true || meta.save_card === 'true';
    // Only on first sight: a redelivered webhook must not switch renewal back on after it was turned off.
    if (!seen && wantsCard && auth?.reusable && auth.authorization_code && tx.customer?.email) {
      const card = {
        authorizationCode: auth.authorization_code,
        email: tx.customer.email,
        cardLast4: auth.last4 ?? null,
        cardBrand: auth.card_type?.trim() || null,
        autoRenew: true,
      };
      await this.prisma.pifCard.upsert({ where: { workspaceId }, create: { workspaceId, ...card }, update: card });
    }

    try {
      // A full month's price buys exactly one month; anything less is left to the coverage rules.
      const full = meta.amount != null && amount >= meta.amount;
      await this.billing.recordPifPayment(
        workspaceId,
        amount,
        reference,
        tx.paid_at ? new Date(tx.paid_at) : new Date(),
        null,
        full ? { months: 1, method: 'paystack' } : undefined,
      );
    } catch (error) {
      // The webhook and the return page raced; the other one recorded it.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
    }
    await this.prisma.pifCard.updateMany({ where: { workspaceId, pendingReference: reference }, data: { pendingReference: null } });
    return true;
  }

  /** Settles or clears an unconfirmed renewal. False means its outcome is still unknown. */
  private async resolvePending(workspaceId: string): Promise<boolean> {
    const card = await this.prisma.pifCard.findUnique({ where: { workspaceId } });
    const reference = card?.pendingReference;
    if (!reference) return true;
    const reply = await this.paystack<PaystackTransaction>(`/transaction/verify/${encodeURIComponent(reference)}`).catch(() => null);
    if (!reply) return false;
    if (reply.ok && reply.data?.status === 'success') return this.settle(reply.data);
    const failed = reply.ok && ['failed', 'abandoned', 'reversed'].includes(reply.data?.status ?? '');
    const neverArrived = !reply.ok && /not found/i.test(reply.message ?? '');
    if (!failed && !neverArrived) return false;
    await this.prisma.pifCard.updateMany({ where: { workspaceId, pendingReference: reference }, data: { pendingReference: null } });
    return true;
  }

  /** Daily, before overdue workspaces are paused (06:00). */
  @Cron('0 5 * * *')
  async renewDueCards() {
    if (!this.secretKey) return;
    const cards = await this.prisma.pifCard.findMany({
      where: { OR: [{ autoRenew: true }, { pendingReference: { not: null } }] },
      select: { workspaceId: true },
    });
    for (const { workspaceId } of cards) {
      try {
        await this.renew(workspaceId);
      } catch (error) {
        this.logger.error(`Card renewal failed for workspace ${workspaceId}`, error as Error);
      }
    }
  }

  private async renew(workspaceId: string, now = new Date()) {
    if (!(await this.resolvePending(workspaceId))) return;
    const { ws, price, payable } = await this.workspace(workspaceId);
    const card = ws.pifCard;
    if (!payable || price === null || !card?.autoRenew || !card.authorizationCode || !card.email) return;
    if (!isCardRenewalDue(ws, now)) return;
    if (card.lastAttemptAt && now.getTime() - card.lastAttemptAt.getTime() < RETRY_GAP_MS) return;

    // Saved before charging: if the answer is lost, the next run asks Paystack instead of charging again.
    const reference = `PIF-R-${workspaceId.slice(0, 8)}-${randomUUID().slice(0, 12)}`;
    const claim = await this.prisma.pifCard.updateMany({
      where: { workspaceId, pendingReference: null },
      data: { pendingReference: reference, lastAttemptAt: now },
    });
    if (claim.count !== 1) return;

    const reply = await this.paystack<PaystackTransaction>('/transaction/charge_authorization', {
      email: card.email,
      amount: Math.round(price * 100),
      currency: 'NGN',
      authorization_code: card.authorizationCode,
      reference,
      metadata: { type: FEE_TYPE, workspace_id: workspaceId, amount: price, save_card: false },
    });
    if (reply.ok && reply.data?.status === 'success') {
      await this.settle({ ...reply.data, reference, metadata: { type: FEE_TYPE, workspace_id: workspaceId, amount: price } });
      return;
    }
    const declined = reply.ok && (reply.data?.status === 'failed' || reply.data?.paused === true);
    const refused = !reply.ok && reply.httpStatus >= 400 && reply.httpStatus < 500;
    if (!declined && !refused) return; // outcome unknown: stays pending

    await this.prisma.pifCard.updateMany({ where: { workspaceId, pendingReference: reference }, data: { pendingReference: null } });
    this.logger.warn(`Card renewal declined for workspace ${workspaceId} (${reference}): ${reply.message ?? reply.data?.status}`);
    await this.notifyDeclined(workspaceId, ws.name);
  }

  private async notifyDeclined(workspaceId: string, workspaceName: string) {
    const admins = await this.prisma.workspaceMember.findMany({
      where: { workspaceId, role: 'ADMIN', isActive: true, joinedAt: { not: null }, user: { isActive: true } },
      include: { user: { select: { email: true, firstName: true, displayName: true } } },
    });
    for (const m of admins) {
      await this.email
        .send(m.user.email, 'NOTIFICATION', {
          title: 'Your card payment did not go through',
          body: 'We could not charge your saved card for your Paid in Full subscription. Pay again from Settings to avoid any interruption.',
          url: '/app/settings#subscription',
          ctaText: 'View subscription',
          recipientName: m.user.displayName || m.user.firstName || undefined,
          workspaceName,
        })
        .catch((e) => this.logger.error(`Card decline notice to ${m.user.email} failed`, e as Error));
    }
  }
}
