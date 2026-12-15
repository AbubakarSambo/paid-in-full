import { SuperAdminService } from './super-admin.service';

function build(existing: unknown = null) {
  const prisma: any = {
    workspace: { findUnique: jest.fn().mockResolvedValue(null) },
    workspaceMember: { findUnique: jest.fn().mockResolvedValue(existing), create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn().mockResolvedValue({ id: 'w1', name: 'Acme', slug: 'acme', status: 'TRIAL' }),
  };
  const members: any = { invite: jest.fn().mockResolvedValue({ email: 'owner@acme.test' }) };
  const svc = new SuperAdminService(prisma, { record: jest.fn() } as any, members, {} as any, {} as any);
  return { svc, prisma, members };
}
const dto: any = { businessName: 'Acme', adminName: 'Owner', adminEmail: 'owner@acme.test' };

describe('newClient: the creator can get into the workspace', () => {
  it.each([{ platformRole: 'SUPER_ADMIN' }, { platformRole: 'CLIENT_SETUP' }])('adds the creator as an active admin ($platformRole)', async (actor) => {
    const { svc, prisma, members } = build();
    await svc.newClient({ id: 'me', ...actor } as any, dto);
    expect(members.invite).toHaveBeenCalled();
    expect(prisma.workspaceMember.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ workspaceId: 'w1', userId: 'me', role: 'ADMIN', joinedAt: expect.any(Date) }),
    });
  });

  it('leaves the membership alone when the creator is the invited admin', async () => {
    const { svc, prisma } = build({ id: 'm1' });
    await svc.newClient({ id: 'me' } as any, dto);
    expect(prisma.workspaceMember.create).not.toHaveBeenCalled();
  });
});
