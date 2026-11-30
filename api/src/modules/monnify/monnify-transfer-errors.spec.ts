import { REPEAT_COOLDOWN_MS, repeatCooldownMinutes } from '../wallet/payout-math';
import { MonnifyRequestError, classifyTransferError, transferMessage } from './monnify.service';

describe('transfer failure reasons', () => {
  it('prefers the comment, where Monnify says why', () => {
    expect(transferMessage({ status: 'FAILED', comment: 'You do not have sufficient balance to process this request.' })).toContain('sufficient balance');
  });
  it('falls back to the other fields and ignores blanks', () => {
    expect(transferMessage({ comment: ' ', responseMessage: 'Declined' })).toBe('Declined');
    expect(transferMessage({ transactionDescription: 'Rejected by bank' })).toBe('Rejected by bank');
    expect(transferMessage({})).toBeUndefined();
  });
});

describe('repeat requests (D07)', () => {
  const error = (message: string, responseCode: string) => new MonnifyRequestError(message, 422, { responseCode, responseMessage: message });

  it('is told apart from a duplicate reference', () => {
    expect(classifyTransferError(error('Duplicate request. Please try again later', 'D07'))).toBe('REPEAT_BLOCKED');
    expect(classifyTransferError(error('Reference already exists', 'D01'))).toBe('DUPLICATE');
  });

  it('holds a line back for a few minutes after a failed attempt', () => {
    const now = Date.now();
    const leg = (status: 'FAILED' | 'SUCCESS', ago: number) => ({ leg: 'VENDOR' as const, amount: 1, reference: 'r', status, createdAt: new Date(now - ago) });
    expect(repeatCooldownMinutes([leg('FAILED', 50_000)], now)).toBe(3);
    expect(repeatCooldownMinutes([leg('FAILED', REPEAT_COOLDOWN_MS)], now)).toBe(0);
    expect(repeatCooldownMinutes([leg('SUCCESS', 1000)], now)).toBe(0);
    expect(repeatCooldownMinutes([], now)).toBe(0);
  });
});
