import { NuvionNotSentError, NuvionRequestError, NuvionService, classifyNuvionError } from './nuvion.service';
import { bankSafeNarration, findNuvionBank, mapNuvionStatus, nuvionErrorMessage } from './nuvion.util';

const BANKS = [
  { bank_code: '000013', bank_name: 'GTBank Plc' },
  { bank_code: '100004', bank_name: 'OPay' },
];
const ACCOUNT = { id: 'acc1', currency: 'NGN', status: 'active', balance: { available: 490_000, current: 600_000 } };

function reply(status: number, body: unknown) {
  return { ok: status < 400, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
}

/** A fake Nuvion keyed by "METHOD /path". */
function build(routes: Record<string, () => ReturnType<typeof reply>> = {}, saved: any = null) {
  const calls: Array<{ key: string; body: any }> = [];
  const all: Record<string, () => ReturnType<typeof reply>> = {
    'GET /bank-codes/NG': () => reply(200, { data: BANKS }),
    'GET /accounts': () => reply(200, { data: { data: [ACCOUNT] } }),
    'POST /counterparties': () => reply(201, { data: { id: 'cp1' } }),
    'POST /payment-details': () => reply(201, { data: { id: 'pd1' } }),
    'POST /transfers': () => reply(201, { data: { id: 't1', status: 'new' } }),
    ...routes,
  };
  global.fetch = jest.fn(async (url: string, init: any) => {
    const key = `${init.method} ${new URL(url).pathname}`;
    calls.push({ key, body: init.body ? JSON.parse(init.body) : undefined });
    return all[key]();
  }) as any;
  const config: any = { get: (k: string) => ({ 'nuvion.apiKey': 'k', 'nuvion.baseUrl': 'https://api.nuvion.test' })[k] };
  const prisma: any = { nuvionConnection: { findUnique: jest.fn().mockResolvedValue(null) }, nuvionRecipient: { findUnique: jest.fn().mockResolvedValue(saved), upsert: jest.fn() } };
  return { svc: new NuvionService(config, prisma), calls, prisma };
}

const params = {
  workspaceId: 'w1',
  amount: 3_500.55,
  reference: 'PIFABC',
  narration: 'SEFEBATCH Ọlá & Sons',
  destinationAccountNumber: '0123456789',
  destinationBankCode: '000013',
  destinationAccountName: 'Ola Sons',
};

const realFetch = global.fetch;
afterAll(() => {
  global.fetch = realFetch;
});

describe('Nuvion rules', () => {
  it('maps bank codes, falling back to an exact name only', () => {
    const list = BANKS.map((b) => ({ code: b.bank_code, name: b.bank_name }));
    expect(findNuvionBank(list, '999992')?.name).toBe('OPay');
    expect(findNuvionBank(list, '058', 'GTBank')?.code).toBe('000013');
    expect(findNuvionBank(list, '058', 'Trust')).toBeNull();
  });

  it('maps statuses', () => {
    expect(['successful', 'failed', 'cancelled', 'reversed', 'new', 'processing', undefined].map(mapNuvionStatus)).toEqual([
      'SUCCESS', 'FAILED', 'FAILED', 'REVERSED', 'PENDING', 'PENDING', 'PENDING',
    ]);
  });

  it('keeps the rejected field in the error message', () => {
    expect(nuvionErrorMessage('POST /transfers', 422, { message: 'Validation failed', validations: [{ narration: { message: 'too long' } }] })).toBe(
      'Nuvion (POST /transfers): Validation failed — narration: too long (HTTP 422)',
    );
  });

  it('cleans narrations', () => {
    expect(bankSafeNarration('Ọlá & Sons — 50%')).toBe('Ola Sons 50');
  });

  it('treats only documented refusals as not sent', () => {
    const kind = (s: number) => classifyNuvionError(new NuvionRequestError('x', s));
    expect([400, 401, 403, 404, 422, 429].map(kind)).toEqual(Array(6).fill('NOT_SENT'));
    expect(kind(409)).toBe('DUPLICATE');
    expect([0, 408, 500, 503, 504].map(kind)).toEqual(Array(5).fill('UNKNOWN'));
    expect(classifyNuvionError(new Error('x'))).toBe('UNKNOWN');
  });
});

describe('Nuvion transfers', () => {
  it('creates the recipient, then sends the exact amount in kobo', async () => {
    const { svc, calls, prisma } = build();
    await expect(svc.initiateSingleTransfer(params)).resolves.toMatchObject({ status: 'PENDING' });
    expect(calls.at(-1)).toEqual({
      key: 'POST /transfers',
      body: {
        account_id: 'acc1', payment_detail_id: 'pd1', counterparty_id: 'cp1', currency: 'NGN', amount: 350_055,
        payment_type: 'bank-transfer', narration: 'SEFEBATCH Ola Sons', unique_reference: 'PIFABC',
      },
    });
    expect(prisma.nuvionRecipient.upsert).toHaveBeenCalled();
    expect(calls.find((c) => c.key === 'POST /counterparties')?.body.profile.registered_address).toMatchObject({
      state: 'Lagos', state_or_province: 'Lagos', postal_code: '100001',
    });
  });

  it('fills in the address of a saved recipient before paying it', async () => {
    const { svc, calls } = build({ 'PATCH /counterparties/cp9': () => reply(200, { data: {} }) }, { counterpartyId: 'cp9', paymentDetailId: 'pd9' });
    await svc.initiateSingleTransfer(params);
    const keys = calls.map((c) => c.key);
    expect(keys.indexOf('PATCH /counterparties/cp9')).toBeLessThan(keys.indexOf('POST /transfers'));
    expect(calls.find((c) => c.key.startsWith('PATCH'))?.body.profile.registered_address.postal_code).toBe('100001');
    expect(keys).not.toContain('POST /counterparties');
  });

  it('still attempts the transfer if that update is refused', async () => {
    const { svc, calls } = build({ 'PATCH /counterparties/cp9': () => reply(422, { message: 'no' }) }, { counterpartyId: 'cp9', paymentDetailId: 'pd9' });
    (svc as any).logger = { warn: jest.fn() };
    await expect(svc.initiateSingleTransfer(params)).resolves.toMatchObject({ status: 'PENDING' });
    expect(calls.at(-1)?.key).toBe('POST /transfers');
  });

  it('creates one recipient for two payments to the same account at once', async () => {
    const { svc, calls } = build();
    await Promise.all([svc.initiateSingleTransfer(params), svc.initiateSingleTransfer({ ...params, reference: 'PIFDEF' })]);
    expect(calls.filter((c) => c.key === 'POST /counterparties')).toHaveLength(1);
    expect(calls.filter((c) => c.key === 'POST /transfers')).toHaveLength(2);
  });

  it('is NOT_SENT when setting up the recipient fails, even on a timeout or server error', async () => {
    const { svc, calls } = build({ 'POST /counterparties': () => reply(503, { message: 'down' }) });
    const error = await svc.initiateSingleTransfer(params).catch((e) => e);
    expect(classifyNuvionError(error)).toBe('NOT_SENT');
    expect(calls.some((c) => c.key === 'POST /transfers')).toBe(false);
  });

  it('is UNKNOWN when the transfer call itself gets a server error', async () => {
    const { svc } = build({ 'POST /transfers': () => reply(503, { message: 'down' }) });
    expect(classifyNuvionError(await svc.initiateSingleTransfer(params).catch((e) => e))).toBe('UNKNOWN');
  });

  it('sends nothing when the leg is no longer claimed', async () => {
    const { svc, calls } = build();
    await expect(svc.initiateSingleTransfer({ ...params, beforeSubmit: async () => false })).rejects.toBeInstanceOf(NuvionNotSentError);
    expect(calls.some((c) => c.key === 'POST /transfers')).toBe(false);
  });

  it('reads the available balance in naira, and unknown is not zero', async () => {
    await expect(build().svc.getWalletBalance('w1')).resolves.toEqual({ available: 4_900, reason: null });
    await expect(build({ 'GET /accounts': () => reply(500, {}) }).svc.getWalletBalance('w1')).resolves.toMatchObject({ available: null });
  });
});

describe('Nuvion webhook registration', () => {
  it('states every outflow event and returns the secret', async () => {
    const { svc, calls } = build({ 'POST /entity-webhooks': () => reply(201, { data: { id: 'h1', secret: 'nv_wsk_x' } }) });
    await expect(svc.registerWebhook('k', 'https://api.test/hook')).resolves.toEqual({ id: 'h1', secret: 'nv_wsk_x' });
    expect(calls[0].body.enabled_events.outflows).toEqual({ created: false, completed: true, failed: true, cancelled: true, refunded: true });
  });
});

describe('Nuvion status check', () => {
  const lookup = (body: unknown, status = 200) => build({ 'GET /transfers': () => reply(status, body) }).svc.getTransferStatus('w1', 'PIFABC');

  it('reads the matching transfer', async () => {
    await expect(lookup({ data: { data: [{ unique_reference: 'PIFABC', status: 'successful' }] } })).resolves.toMatchObject({ status: 'SUCCESS' });
  });

  it('is NOT_FOUND only for an empty list', async () => {
    await expect(lookup({ data: { data: [] } })).resolves.toEqual({ status: 'NOT_FOUND' });
  });

  it.each([
    ['an error', { message: 'no' }, 500],
    ['an unexpected shape', { data: {} }, 200],
    ['another transfer', { data: { data: [{ unique_reference: 'OTHER', status: 'successful' }] } }, 200],
    ['a non-JSON page', '<html>', 200],
  ])('throws on %s, so the payment stays locked', async (_name, body, status) => {
    await expect(lookup(body, status as number)).rejects.toThrow();
  });
});
