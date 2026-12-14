import { createHmac } from 'crypto';
import { encryptSecret } from '../../common/encryption';
import { MonnifyService, classifyTransferError } from './monnify.service';

const KEY = 'test-encryption-key';
const config: Record<string, unknown> = {
  'monnify.baseUrl': 'https://monnify.test',
  'monnify.apiKey': 'platform-key',
  'monnify.secretKey': 'platform-secret',
  'monnify.encryptionKey': KEY,
};
const connection = { apiKeyEnc: encryptSecret('own-key', KEY), secretKeyEnc: encryptSecret('own-secret', KEY), sourceAccountNumber: '1111111111' };

function build({ connected = true, leg = null as object | null, status = 'SUCCESS' } = {}) {
  const prisma: any = {
    monnifyConnection: { findUnique: jest.fn().mockResolvedValue(connected ? connection : null) },
    batchItemPayout: { findFirst: jest.fn().mockResolvedValue(leg) },
  };
  const ledger: any = { applyTransferOutcome: jest.fn().mockResolvedValue({ found: true }) };
  const fetchMock = jest.fn(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () => ({
      requestSuccessful: true,
      responseBody: url.includes('/auth/login') ? { accessToken: 'token', expiresIn: 3600 } : { status, reference: 'ref-1' },
    }),
  }));
  global.fetch = fetchMock as any;
  const svc = new MonnifyService({ get: (k: string) => config[k] } as any, prisma, {} as any, ledger, {} as any);
  return { svc, prisma, ledger, fetchMock };
}

const params = { amount: 100, reference: 'ref-1', narration: 'n', destinationAccountNumber: '2222222222', destinationBankCode: '058', destinationAccountName: 'V' };

const event = (secret: string, eventType = 'FAILED_DISBURSEMENT') => {
  const body = JSON.stringify({ eventType, eventData: { reference: 'ref-1' } });
  return [body, createHmac('sha512', secret).update(body).digest('hex')] as const;
};

describe("a company's own Monnify account", () => {
  const realFetch = global.fetch;
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('pays with its keys, out of its wallet', async () => {
    const { svc, fetchMock } = build();
    await svc.companyTransfer('w', { ...params, sourceAccountNumber: '9999999999' });
    const [login, transfer] = fetchMock.mock.calls as any[];
    expect(login[1].headers.Authorization).toBe(`Basic ${Buffer.from('own-key:own-secret').toString('base64')}`);
    expect(JSON.parse(transfer[1].body).sourceAccountNumber).toBe('1111111111');
  });

  it('sends nothing when it has no keys, rather than using the platform account', async () => {
    const { svc, fetchMock } = build({ connected: false });
    const error = await svc.companyTransfer('w', params).catch((e) => e);
    expect(classifyTransferError(error)).toBe('NOT_SENT');
    expect(fetchMock).not.toHaveBeenCalled();
    // Without keys a sent transfer's outcome is unknown, never "not found".
    await expect(svc.companyTransferStatus('w', 'ref-1')).rejects.toThrow('not saved');
  });

  it('refuses events signed with any other secret', async () => {
    const { svc, ledger } = build({ leg: { reference: 'ref-1', transferReference: 'ref-1' } });
    await expect(svc.processCompanyWebhook('w', ...event('platform-secret'))).rejects.toThrow('Invalid webhook signature');
    expect(ledger.applyTransferOutcome).not.toHaveBeenCalled();
  });

  it("only touches the company's own payments", async () => {
    const { svc, prisma, ledger } = build({ leg: null });
    await expect(svc.processCompanyWebhook('w', ...event('own-secret'))).resolves.toMatchObject({ handled: 'UNKNOWN_REFERENCE' });
    expect(prisma.batchItemPayout.findFirst.mock.calls[0][0].where).toMatchObject({ workspaceId: 'w', provider: 'monnify_own' });
    expect(ledger.applyTransferOutcome).not.toHaveBeenCalled();
  });

  it('applies what Monnify reports, not what the event claims', async () => {
    const { svc, ledger } = build({ leg: { reference: 'ref-1', transferReference: 'ref-1' }, status: 'SUCCESS' });
    await svc.processCompanyWebhook('w', ...event('own-secret'));
    expect(ledger.applyTransferOutcome).toHaveBeenCalledWith('ref-1', 'SUCCESS', expect.anything());
  });
});
