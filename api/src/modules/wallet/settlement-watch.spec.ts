import { createHmac } from 'crypto';
import { MonnifyRequestError, MonnifyService } from '../monnify/monnify.service';
import { readSettlement } from './settlement-status';
import { WalletService } from './wallet.service';

describe('readSettlement', () => {
  it('is settled only when every beneficiary is', () => {
    expect(readSettlement({ beneficiaries: [{ settlementStatus: 'SUCCESS' }] })).toEqual({ settled: true, status: 'SUCCESS' });
    expect(readSettlement({ beneficiaries: [{ settlementStatus: 'SUCCESS' }, { settlementStatus: 'PENDING' }] })).toEqual({ settled: false, status: 'PENDING' });
  });
  it('never treats an unrecognised response as settled', () => {
    for (const body of [undefined, {}, { beneficiaries: [] }, { beneficiaries: [{}] }, { transaction: { paymentStatus: 'PAID' } }]) {
      expect(readSettlement(body)).toEqual({ settled: false, status: 'UNKNOWN' });
    }
  });
});

describe('checkSettlements (watch only)', () => {
  function build(detail: (ref: string) => Promise<unknown>, mock = false) {
    const updates: any[] = [];
    const prisma: any = {
      walletTopup: {
        findMany: jest.fn().mockResolvedValue([{ id: 't1', reference: 'MNFY|1' }, { id: 't2', reference: 'MNFY|2' }]),
        update: jest.fn(async (a: any) => updates.push(a)),
      },
    };
    const monnify: any = { mockMode: mock, getSettlementDetail: jest.fn(detail) };
    const svc = new WalletService(prisma, {} as any, monnify, {} as any, {} as any);
    (svc as any).logger = { log: jest.fn(), warn: jest.fn() };
    return { svc, updates, prisma, monnify };
  }

  it('records settled and unsettled top-ups, and nothing else', async () => {
    const { svc, updates } = build(async (ref) => ({ beneficiaries: [{ settlementStatus: ref === 'MNFY|1' ? 'SUCCESS' : 'PENDING' }] }));
    expect(await svc.checkSettlements()).toMatchObject({ checked: 2, settled: 1, errors: 0 });
    expect(updates[0].data.settledAt).toBeInstanceOf(Date);
    expect(updates[1].data.settledAt).toBeUndefined();
    expect(updates[1].data.settlementStatus).toBe('PENDING');
    expect(Object.keys(updates[0].data).every((k) => k.startsWith('settle'))).toBe(true);
  });

  it('keeps going after a failed lookup', async () => {
    const { svc, updates } = build(async (ref) => {
      if (ref === 'MNFY|1') throw new MonnifyRequestError('nope', 404);
      return { beneficiaries: [{ settlementStatus: 'SUCCESS' }] };
    });
    expect(await svc.checkSettlements()).toMatchObject({ checked: 2, settled: 1, errors: 1 });
    expect(updates[0].data).toMatchObject({ settlementStatus: 'NOT_FOUND' });
  });

  it('does nothing in mock mode', async () => {
    const { svc, monnify } = build(async () => ({}), true);
    expect(await svc.checkSettlements()).toEqual({ skipped: true });
    expect(monnify.getSettlementDetail).not.toHaveBeenCalled();
  });
});

describe('SETTLEMENT webhook', () => {
  it('keeps the payload and asks for a settlement check', async () => {
    const config = { get: (k: string) => ({ 'monnify.secretKey': 's', 'monnify.mockMode': false })[k] };
    const prisma: any = { monnifySettlementEvent: { create: jest.fn().mockResolvedValue({}) } };
    const wallet: any = { checkSettlements: jest.fn().mockResolvedValue({}) };
    const svc = new MonnifyService(config as any, prisma, wallet, {} as any, {} as any);
    const body = JSON.stringify({ eventType: 'SETTLEMENT', eventData: { settlementReference: 'S1' } });
    const res = await svc.processWebhook(body, createHmac('sha512', 's').update(body).digest('hex'));
    expect(res).toEqual({ received: true, handled: 'SETTLEMENT' });
    expect(prisma.monnifySettlementEvent.create).toHaveBeenCalledWith({ data: { payload: JSON.parse(body) } });
    expect(wallet.checkSettlements).toHaveBeenCalled();
  });
});
