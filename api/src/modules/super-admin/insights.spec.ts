import 'reflect-metadata';
import { CAPABILITIES_KEY } from '../../common/decorators/require-capability.decorator';
import { Capability, hasCapability } from '../../common';
import { SuperAdminController } from './super-admin.controller';

describe('platform insights access', () => {
  it('the insights route requires the SUPER_ADMIN capability, not just client-setup', () => {
    const required = Reflect.getMetadata(CAPABILITIES_KEY, SuperAdminController.prototype.insightsReport);
    expect(required).toEqual([Capability.SUPER_ADMIN]);
  });

  it('client-setup staff and workspace admins do not pass it', () => {
    expect(hasCapability({ platformRole: 'CLIENT_SETUP' } as any, Capability.SUPER_ADMIN)).toBe(false);
    expect(hasCapability({ role: 'ADMIN', workspaceId: 'w' } as any, Capability.SUPER_ADMIN)).toBe(false);
    expect(hasCapability({ platformRole: 'SUPER_ADMIN' } as any, Capability.SUPER_ADMIN)).toBe(true);
  });
});

describe('support usage view', () => {
  it('is open to client-setup staff (controller default), not restricted to SUPER_ADMIN', () => {
    expect(Reflect.getMetadata(CAPABILITIES_KEY, SuperAdminController.prototype.usage)).toBeUndefined();
    expect(Reflect.getMetadata(CAPABILITIES_KEY, SuperAdminController)).toEqual([Capability.CLIENT_SETUP]);
  });

  it('returns counts and dates only, never an amount, balance or volume', async () => {
    const { InsightsService } = await import('./insights.service');
    const now = new Date();
    const prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          { id: 'w1', name: 'Acme', status: 'ACTIVE', plan_tier: 'STARTER', created_at: now, members: 3n, active_users: 2n, active_days: 5n, pay_count: 4n, fail_count: 1n, last_activity: now, last_payment: now },
        ])
        .mockResolvedValue([]),
    };
    const out = await new InsightsService(prisma as any).usage(30);
    const json = JSON.stringify(out).toLowerCase();
    for (const banned of ['volume', 'amount', 'balance', 'naira', 'topup', 'wht']) expect(json).not.toContain(banned);
    expect(out.workspaces[0]).toMatchObject({ name: 'Acme', activeDays: 5, paymentCount: 4, failedCount: 1, daysSinceActivity: 0 });
    expect(out.weekdays).toHaveLength(7);
  });
});
