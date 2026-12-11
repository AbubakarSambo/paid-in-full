import { BadRequestException } from '@nestjs/common';
import { AuthService } from './auth.service';

/** A filled honeypot must stop sign-up before anything is looked up, created or emailed. */
function build() {
  const prisma = { user: { findFirst: jest.fn() }, $transaction: jest.fn() };
  const email = { send: jest.fn() };
  const service = new AuthService(prisma as any, {} as any, { get: jest.fn() } as any, email as any);
  return { service, prisma, email };
}

const dto = { workspaceName: 'Acme Ltd', email: 'bot@example.com', password: 'longenough1', name: 'Bot Name' };

describe('register honeypot', () => {
  it('rejects a filled honeypot without touching the database or sending email', async () => {
    const { service, prisma, email } = build();
    await expect(service.register({ ...dto, hpCheck: 'http://spam.example' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(email.send).not.toHaveBeenCalled();
  });

  it('treats a whitespace-only honeypot as filled', async () => {
    const { service, prisma } = build();
    await expect(service.register({ ...dto, hpCheck: '   ' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it('lets an empty or missing honeypot continue to the normal checks', async () => {
    for (const hpCheck of [undefined, '']) {
      const { service, prisma } = build();
      prisma.user.findFirst.mockResolvedValue({ hasPassword: true });
      await expect(service.register({ ...dto, hpCheck } as any)).rejects.not.toBeInstanceOf(BadRequestException);
      expect(prisma.user.findFirst).toHaveBeenCalledTimes(1);
    }
  });
});
