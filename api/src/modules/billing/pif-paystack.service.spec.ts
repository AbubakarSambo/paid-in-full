import { createHmac } from 'crypto';
import { PifPaystackService } from './pif-paystack.service';

const SECRET = 'sk_test_x';
const WS = '11111111-2222-3333-4444-555555555555';

function setup(card: Record<string, unknown> | null = null) {
  const state = { card: card ? { workspaceId: WS, ...card } : null, payments: new Set<string>() };
  const prisma = {
    billingPayment: { findUnique: jest.fn(async ({ where }) => (state.payments.has(where.monnifyReference) ? {} : null)) },
    pifCard: {
      findUnique: jest.fn(async () => state.card),
      upsert: jest.fn(async ({ create }) => (state.card = create)),
      updateMany: jest.fn(async ({ where, data }) => {
        const c = state.card as any;
        if (!c || (where.pendingReference !== undefined && (c.pendingReference ?? null) !== where.pendingReference)) return { count: 0 };
        Object.assign(c, data);
        return { count: 1 };
      }),
      findMany: jest.fn(async () => (state.card ? [{ workspaceId: WS }] : [])),
    },
    workspace: {
      findUnique: jest.fn(async () => ({
        name: 'Acme', status: 'ACTIVE', isGrandfathered: false, monthlyAmount: 45_000, subscription: null,
        paidUntil: new Date(), nextDueDate: new Date(), trialEndDate: null, pifCard: state.card,
      })),
    },
    workspaceMember: { findMany: jest.fn(async () => []) },
  };
  const billing = { recordPifPayment: jest.fn(async (_w, _a, ref: string) => void state.payments.add(ref)) };
  const config = { get: (k: string) => ({ 'paystack.secretKey': SECRET, 'paystack.baseUrl': 'https://ps.test' })[k] };
  const service = new PifPaystackService(prisma as any, config as any, billing as any, { send: jest.fn() } as any);
  return { service, billing, state };
}

const charge = (p: Record<string, unknown> = {}) => ({
  reference: 'PIF-1', amount: 4_500_000, currency: 'NGN', customer: { email: 'a@b.test' },
  metadata: { type: 'pif_fee', workspace_id: WS, amount: 45_000, save_card: true },
  authorization: { authorization_code: 'AUTH_1', reusable: true, last4: '4081', card_type: 'visa' },
  ...p,
});
const signed = (data: unknown) => {
  const body = Buffer.from(JSON.stringify({ event: 'charge.success', data }));
  return [body, createHmac('sha512', SECRET).update(body).digest('hex')] as const;
};
const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;

afterEach(() => jest.restoreAllMocks());

describe('Paystack fee webhook', () => {
  it('rejects a wrong signature', async () => {
    const { service, billing } = setup();
    const [body] = signed(charge());
    await expect(service.handleWebhook(body, 'ab'.repeat(64))).rejects.toThrow('Invalid signature');
    expect(billing.recordPifPayment).not.toHaveBeenCalled();
  });

  it('records one month and saves the card the customer asked to renew with', async () => {
    const { service, billing, state } = setup();
    await service.handleWebhook(...signed(charge()));
    expect(billing.recordPifPayment).toHaveBeenCalledWith(WS, 45_000, 'PIF-1', expect.any(Date), null, { months: 1, method: 'paystack' });
    expect(state.card).toMatchObject({ authorizationCode: 'AUTH_1', autoRenew: true });
  });

  it('does not switch renewal back on when the same payment is delivered again', async () => {
    const { service, state } = setup();
    await service.handleWebhook(...signed(charge()));
    Object.assign(state.card as object, { autoRenew: false });
    await service.handleWebhook(...signed(charge()));
    expect(state.card).toMatchObject({ autoRenew: false });
  });

  it('ignores transactions that are not our fee', async () => {
    const { service, billing } = setup();
    await service.handleWebhook(...signed(charge({ metadata: { type: 'subscription', workspace_id: WS } })));
    expect(billing.recordPifPayment).not.toHaveBeenCalled();
  });
});

describe('card renewal', () => {
  const saved = { autoRenew: true, authorizationCode: 'AUTH_1', email: 'a@b.test', pendingReference: null, lastAttemptAt: null };

  it('keeps an unanswered charge pending and does not charge again until Paystack knows the outcome', async () => {
    const { service, state } = setup({ ...saved });
    const fetch = jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('timeout'));
    await service.renewDueCards();
    const reference = (state.card as any).pendingReference;
    expect(reference).toMatch(/^PIF-R-/);

    fetch.mockResolvedValueOnce(answer({ status: true, data: { status: 'ongoing' } }));
    await service.renewDueCards();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[1][0])).toContain(`/transaction/verify/${reference}`);
  });

  it('clears a declined charge and waits before retrying', async () => {
    const { service, state, billing } = setup({ ...saved });
    const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(answer({ status: true, data: { status: 'failed' } }));
    await service.renewDueCards();
    await service.renewDueCards();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((state.card as any).pendingReference).toBeNull();
    expect(billing.recordPifPayment).not.toHaveBeenCalled();
  });
});
