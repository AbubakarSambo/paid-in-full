import { ValidationPipe } from '@nestjs/common';
import { CreateClientErrorDto } from './dto/create-client-error.dto';
import { toClientErrorRecord } from './client-error-record';

// The same options as main.ts: an unlisted field refuses the whole report.
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
const accept = (body: object) => pipe.transform(body, { type: 'body', metatype: CreateClientErrorDto });
const base = { message: 'boom', stack: 'at x', url: 'https://app.paidinfull.app/app/batches' };

describe('client error reports', () => {
  it.each([
    ['a page crash', { componentStack: 'in BatchesPage' }],
    ['a script error', { type: 'window.onerror' }],
    ['a failed request', { type: 'unhandledrejection' }],
  ])('accepts what the app sends for %s', async (_name, extra) => {
    await expect(accept({ ...base, ...extra })).resolves.toMatchObject(extra);
  });

  it('accepts an empty message and gives it a name', async () => {
    expect(toClientErrorRecord(await accept({ message: '' })).message).toBe('Unknown error');
  });

  it('records how it was caught, the page structure and the device', () => {
    expect(toClientErrorRecord({ message: 'boom', componentStack: 'in X' }, 'TestBrowser')).toMatchObject({
      source: 'react',
      metadata: { componentStack: 'in X' },
      userAgent: 'TestBrowser',
    });
    expect(toClientErrorRecord({ message: 'boom', type: 'unhandledrejection' }).source).toBe('unhandledrejection');
  });

  it('shortens oversized reports', () => {
    const r = toClientErrorRecord({ message: 'm'.repeat(5000), stack: 's'.repeat(50000) });
    expect([r.message.length, r.stack?.length]).toEqual([2000, 20000]);
  });

  it('never stores links that grant access', () => {
    const secret = 'Abc123secretTOKEN456';
    const r = toClientErrorRecord({
      message: `failed at https://app.paidinfull.app/i/${secret}`,
      stack: `at https://app.paidinfull.app/m/${secret}:1:2\n at https://app.paidinfull.app/set-password?token=${secret}&reset=1`,
      url: `https://app.paidinfull.app/login?verify=${secret}#x`,
      componentStack: `/i/${secret}`,
    });
    expect(JSON.stringify(r)).not.toContain(secret);
    expect(r.url).toBe('https://app.paidinfull.app/login');
    expect(toClientErrorRecord({ message: 'x', url: `https://app.paidinfull.app/i/${secret}` }).url).toBe('https://app.paidinfull.app/i/[hidden]');
  });
});
