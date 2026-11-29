import { MonnifyService } from './monnify.service';

function build() {
  const cfg: Record<string, unknown> = { 'monnify.secretKey': 's', 'monnify.apiKey': 'k', 'monnify.contractCode': 'c', 'monnify.mockMode': false, 'monnify.relayUrl': 'https://relay.test', 'monnify.baseUrl': 'https://api.monnify.com' };
  const svc = new MonnifyService({ get: (k: string) => cfg[k] } as any, {} as any, {} as any, {} as any, {} as any);
  (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  (svc as any).relayUrl = 'https://relay.test';
  (svc as any).baseUrl = 'https://api.monnify.com';
  return svc as any;
}

describe('relay request headers', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  function capture() {
    const calls: any[] = [];
    global.fetch = jest.fn(async (_url: any, init: any) => {
      calls.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ requestSuccessful: true }) } as any;
    }) as any;
    return calls;
  }

  it('forwards Content-Type: application/json with a body, which Monnify needs (else a bare 500 / code 99)', async () => {
    const calls = capture();
    await build().rawRequest('/api/v2/disbursements/single', 'POST', { amount: 1 }, { Authorization: 'Bearer t' });
    expect(calls[0].headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer t' });
  });

  it('does not add a content type to body-less calls', async () => {
    const calls = capture();
    await build().rawRequest('/api/v1/auth/login', 'POST', undefined, { Authorization: 'Basic x' });
    await build().rawRequest('/api/v1/banks', 'GET', undefined, { Authorization: 'Bearer t' });
    expect(calls[0].headers).toEqual({ Authorization: 'Basic x' });
    expect(calls[1].headers).toEqual({ Authorization: 'Bearer t' });
  });
});
