import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SheetsService } from '../sheets/sheets.service';
import { PayoutLedgerService, TransferOutcome } from '../wallet/payout-ledger.service';
import { NuvionService } from './nuvion.service';

type Json = Record<string, any>;

/** HMAC-SHA256 of "{timestamp}.{raw body}", hex. */
export function verifyNuvionSignature(rawBody: string, timestamp: string | undefined, signature: string | undefined, secret: string): boolean {
  if (!timestamp || !signature) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex'));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

@Injectable()
export class NuvionWebhookService {
  private readonly logger = new Logger(NuvionWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly nuvion: NuvionService,
    private readonly ledger: PayoutLedgerService,
    private readonly notifications: NotificationsService,
    private readonly sheets: SheetsService,
  ) {}

  async receive(workspaceId: string, rawBody: string, timestamp: string | undefined, signature: string | undefined) {
    const secret = await this.nuvion.webhookSecret(workspaceId);
    if (!secret || !verifyNuvionSignature(rawBody, timestamp, signature, secret)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
    const { event, data } = JSON.parse(rawBody) as { event?: string; data?: Json };
    if (!event?.startsWith('outflows.') || !data) return { received: true };

    // A reversal is reported nowhere else, so a failure here is left for Nuvion to retry.
    if (event === 'outflows.refunded') await this.refunded(workspaceId, data);
    // Anything else is also picked up by the status check, so Nuvion is answered straight away.
    else void this.refresh(workspaceId, String(data.unique_reference)).catch((e) => this.logger.warn(`Nuvion ${event}: ${(e as Error).message}`));
    return { received: true };
  }

  private legs(workspaceId: string, transferReference: string) {
    return this.prisma.batchItemPayout.findMany({ where: { workspaceId, provider: 'nuvion', transferReference }, select: { status: true } });
  }

  /** Events can arrive out of order, so the event only prompts a fresh read. */
  async refresh(workspaceId: string, reference: string) {
    const legs = await this.legs(workspaceId, reference);
    if (!legs.length) return;
    const { status, message } = await this.nuvion.getTransferStatus(workspaceId, reference);
    if (status === 'PENDING' || status === 'NOT_FOUND') return;
    // "Failed" after we recorded success means the money came back.
    const outcome = status === 'FAILED' && legs.some((l) => l.status === 'SUCCESS') ? 'REVERSED' : status;
    await this.apply(workspaceId, reference, outcome, message);
  }

  private async refunded(workspaceId: string, data: Json) {
    const originalId = data.meta?.source_payment_id as string | undefined;
    const original = originalId ? await this.nuvion.getTransferById(workspaceId, originalId) : null;
    const legs = original?.reference ? await this.legs(workspaceId, original.reference) : [];
    const partial = !!original && (data.meta?.is_partial_refund === true || Number(data.amount) < original.amount);
    if (!original || !legs.length || partial) {
      // Not safe to reopen a payment on a guess; a person has to look.
      this.logger.error(`Nuvion returned money that could not be applied (credit ${data.id}, original ${originalId ?? 'not named'})`);
      await this.notify(workspaceId, 'Money was returned to your Nuvion account', `${naira(data.amount)} came back and no payment was changed. Check it in the Nuvion dashboard.`);
      return;
    }
    await this.apply(workspaceId, original.reference, 'REVERSED');
  }

  private async apply(workspaceId: string, reference: string, outcome: TransferOutcome, message?: string) {
    const res = await this.ledger.applyTransferOutcome(reference, outcome, { message: outcome === 'REVERSED' ? undefined : message, source: 'webhook' });
    if (!res.changed) return;
    if (outcome === 'REVERSED') {
      await this.notify(workspaceId, 'A payment was reversed', 'A vendor payment from Nuvion was returned. The line is no longer paid.', res.batchIds[0]);
    }
    for (const batchId of res.batchIds) void this.sheets.syncBatch(workspaceId, batchId);
  }

  private notify(workspaceId: string, title: string, body: string, batchId?: string) {
    return this.notifications.notify(workspaceId, 'disbursement_result', {
      title,
      body,
      url: batchId ? `/app?tab=batches&batch=${batchId}` : '/app?tab=batches',
    });
  }
}

const naira = (kobo: unknown) => `₦${(Number(kobo) / 100).toLocaleString('en-NG')}`;
