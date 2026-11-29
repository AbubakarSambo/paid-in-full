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
