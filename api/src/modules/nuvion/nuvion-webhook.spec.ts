import { createHmac } from 'crypto';
import { NuvionWebhookService } from './nuvion-webhook.service';

const SECRET = 'nv_wsk_test';
const TIME = '2026-12-08T09:31:12.129Z';

function build({ legs = [{ status: 'SUCCESS' }], status = 'SUCCESS' } = {}) {
  const prisma: any = { batchItemPayout: { findMany: jest.fn().mockResolvedValue(legs) } };
  const nuvion: any = {
    webhookSecret: jest.fn().mockResolvedValue(SECRET),
    getTransferStatus: jest.fn().mockResolvedValue({ status }),
    getTransferById: jest.fn().mockResolvedValue({ reference: 'PIFABC', amount: 5000 }),
  };
  const ledger: any = { applyTransferOutcome: jest.fn().mockResolvedValue({ changed: 1, batchIds: ['b1'] }) };
  const notifications: any = { notify: jest.fn() };
  const svc = new NuvionWebhookService(prisma, nuvion, ledger, notifications, { queueBatchSync: jest.fn() } as any);
  (svc as any).logger = { warn: jest.fn(), error: jest.fn() };
  const send = (event: string, data: object, secret = SECRET) => {
    const body = JSON.stringify({ event, data });
    return svc.receive('w1', body, TIME, createHmac('sha256', secret).update(`${TIME}.${body}`).digest('hex'));
  };
  return { svc, send, ledger, notifications, prisma };
}

const reversal = { id: 'c1', amount: 5000, meta: { source_payment_id: 't1', is_partial_refund: false } };

describe('Nuvion webhook', () => {
  it('refuses a wrong signature', async () => {
    const { send, ledger } = build();
    await expect(send('outflows.refunded', reversal, 'nv_wsk_other')).rejects.toThrow('Invalid webhook signature');
    expect(ledger.applyTransferOutcome).not.toHaveBeenCalled();
  });

  it('reverses a paid transfer and tells the team', async () => {
    const { send, ledger, notifications, prisma } = build();
    await send('outflows.refunded', reversal);
    expect(prisma.batchItemPayout.findMany.mock.calls[0][0].where).toMatchObject({ workspaceId: 'w1', transferReference: 'PIFABC' });
    expect(ledger.applyTransferOutcome).toHaveBeenCalledWith('PIFABC', 'REVERSED', expect.anything());
    expect(notifications.notify).toHaveBeenCalled();
  });

  it.each([
    ['a partial refund', { ...reversal, amount: 100 }],
    ['a refund that names no transfer', { id: 'c1', amount: 5000, meta: {} }],
  ])('changes nothing for %s, but says so', async (_name, data) => {
    const { send, ledger, notifications } = build();
    await send('outflows.refunded', data);
    expect(ledger.applyTransferOutcome).not.toHaveBeenCalled();
    expect(notifications.notify).toHaveBeenCalled();
  });

  it('applies what Nuvion says now, not what the event claims', async () => {
    const { svc, ledger } = build({ legs: [{ status: 'PROCESSING' }], status: 'PENDING' });
    await svc.refresh('w1', 'PIFABC');
    expect(ledger.applyTransferOutcome).not.toHaveBeenCalled();
  });

  it('treats failed-after-success as a reversal', async () => {
    const { svc, ledger } = build({ status: 'FAILED' });
    await svc.refresh('w1', 'PIFABC');
    expect(ledger.applyTransferOutcome).toHaveBeenCalledWith('PIFABC', 'REVERSED', expect.anything());
  });
});
