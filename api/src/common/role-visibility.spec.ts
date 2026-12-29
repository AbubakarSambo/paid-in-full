import { Reflector } from '@nestjs/core';
import { ForbiddenException, RequestMethod } from '@nestjs/common';
import { CapabilityGuard } from './guards/capability.guard';
import { Role } from './decorators/roles.decorator';
import { BatchesController } from '../modules/batches/batches.controller';
import { BudgetsController } from '../modules/budgets/budgets.controller';
import { QueueController } from '../modules/queue/queue.controller';
import { RecurringController } from '../modules/recurring/recurring.controller';
import { ReportsController } from '../modules/reports/reports.controller';
import { RequisitionsController } from '../modules/requisitions/requisitions.controller';
import { SettlementController } from '../modules/settlement/settlement.controller';
import { StockController } from '../modules/stock/stock.controller';
import { UsersController } from '../modules/users/users.controller';
import { VendorsController } from '../modules/vendors/vendors.controller';
import { WalletController } from '../modules/wallet/wallet.controller';
import { WhtController } from '../modules/wht/wht.controller';
import { VendorsService } from '../modules/vendors/vendors.service';
import { QueueAttachmentsService } from '../modules/queue/queue-attachments.service';
import { ActivityService } from '../modules/platform/activity.service';
import { canReadAppConfigKey } from '../modules/app-config/app-config.keys';

const { VIEWER, REQUESTER, PROCUREMENT, POSTER, APPROVER, PAYER, ADMIN } = Role;
const ALL = Object.values(Role);
const COMPANY = [VIEWER, APPROVER, PAYER, ADMIN];
const user = (role: Role, isBiller = false) => ({ id: 'me', workspaceId: 'w', role, isBiller, isPlatformAdmin: false, platformRole: null }) as never;

/** Runs the real guard against the metadata on the real controller method. */
async function allowed(cls: any, method: string, role: Role, isBiller = false): Promise<boolean> {
  const handler = cls.prototype[method];
  if (!handler) throw new Error(`${cls.name}.${method} does not exist`);
  const guard = new CapabilityGuard(new Reflector(), {} as never);
  const ctx = { getHandler: () => handler, getClass: () => cls, switchToHttp: () => ({ getRequest: () => ({ user: user(role, isBiller) }) }) };
  try {
    return await guard.canActivate(ctx as never);
  } catch (e) {
    if (e instanceof ForbiddenException) return false;
    throw e;
  }
}

const READS: [string, any, string[], Role[]][] = [
  ['batches', BatchesController, ['list', 'exportReceipts', 'findOne', 'whatsapp'], [...COMPANY, PROCUREMENT, POSTER]],
  ['queue', QueueController, ['lanes', 'rejected', 'findOne', 'listAttachments', 'listComments'], [...COMPANY, PROCUREMENT, POSTER]],
  ['recurring', RecurringController, ['list'], [...COMPANY, PROCUREMENT, POSTER]],
  ['vendor register', VendorsController, ['tags', 'missingInfo', 'exportCsv', 'exportPdf', 'findOne'], [...COMPANY, PROCUREMENT, POSTER]],
  ['budgets', BudgetsController, ['overview', 'variance', 'findAll'], COMPANY],
  ['reports', ReportsController, ['moneyOut', 'wht', 'moneyOutCsv', 'vendorDebt', 'spendByVendor', 'sales', 'exportCsv', 'exportPdf'], COMPANY],
  ['wallet', WalletController, ['summary', 'listLedger', 'listTopups'], COMPANY],
  ['wallet balance', WalletController, ['getBalance'], [...COMPANY, POSTER]],
  ['WHT ledger', WhtController, ['listLedger'], COMPANY],
  ['settlement', SettlementController, ['findAll', 'findOne'], COMPANY],
  ['team', UsersController, ['list', 'listWorkspaceMembers'], COMPANY],
  ['requisitions and form pick-lists', RequisitionsController, ['list', 'findOne', 'listAttachments'], ALL],
  ['vendor picker', VendorsController, ['list', 'listBanks'], ALL],
  ['stock picker', StockController, ['list'], ALL],
];

describe('role visibility', () => {
  it.each(READS)('%s', async (_name, cls, methods, roles) => {
    for (const m of methods) {
      const got: Role[] = [];
      for (const r of ALL) if (await allowed(cls, m, r)) got.push(r);
      expect([m, got.sort()]).toEqual([m, [...roles].sort()]);
    }
  });

  it('covers every batch route, and actions keep their own capability', async () => {
    const routes = Object.getOwnPropertyNames(BatchesController.prototype).filter((m) => m !== 'constructor' && Reflect.hasMetadata('path', (BatchesController.prototype as any)[m]));
    expect(routes.length).toBeGreaterThan(15);
    for (const m of routes) {
      expect([m, await allowed(BatchesController, m, REQUESTER)]).toEqual([m, false]);
      // Posters and procurement can look at batches but not act on them.
      const isRead = Reflect.getMetadata('method', (BatchesController.prototype as any)[m]) === RequestMethod.GET;
      for (const r of [POSTER, PROCUREMENT]) expect([m, r, await allowed(BatchesController, m, r)]).toEqual([m, r, isRead]);
    }
    expect(await allowed(BatchesController, 'cancel', APPROVER)).toBe(true);
    expect(await allowed(BatchesController, 'disburse', PAYER)).toBe(true);
  });

  it('posters and up can delete vendors', async () => {
    const got: Role[] = [];
    for (const r of ALL) if (await allowed(VendorsController, 'remove', r)) got.push(r);
    expect(got.sort()).toEqual([POSTER, APPROVER, PAYER, ADMIN].sort());
  });

  it('billers keep the sales report whatever their role, and nothing else in reports', async () => {
    expect(await allowed(ReportsController, 'sales', POSTER, true)).toBe(true);
    expect(await allowed(ReportsController, 'salesCsv', REQUESTER, true)).toBe(true);
    expect(await allowed(ReportsController, 'moneyOut', POSTER, true)).toBe(false);
  });

  it('hides bank and sheet settings from restricted roles', () => {
    for (const k of ['wht_account', 'payment_account', 'sheets_url']) expect([k, canReadAppConfigKey(user(POSTER), k)]).toEqual([k, false]);
    expect(canReadAppConfigKey(user(REQUESTER), 'business_units_required')).toBe(true);
    expect(canReadAppConfigKey(user(REQUESTER, true), 'payment_account')).toBe(true);
    expect(canReadAppConfigKey(user(VIEWER), 'wht_account')).toBe(true);
  });

  it('the vendor pick-list never carries bank details and searches names only', async () => {
    const row = { id: 'v', name: 'Acme', isActive: true, isBankVerified: true, bankCode: '058', bankAccountNumber: '0123456789' };
    const vendor = { findMany: jest.fn(async () => [row]), count: jest.fn(async () => 1) };
    const svc = Object.assign(Object.create(VendorsService.prototype), { prisma: { vendor } }) as VendorsService;
    const res = await svc.pickList('w', { search: '0123456789' } as never);
    expect(JSON.stringify(res)).not.toContain('0123456789');
    expect(res.data[0]).toMatchObject({ name: 'Acme', hasBankDetails: true, bankAccountNumber: null });
    expect(vendor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: 'w', isActive: true, name: { contains: '0123456789', mode: 'insensitive' } } }),
    );
  });

  describe('attachment downloads', () => {
    const run = async (role: Role, own: number, approver: number) => {
      const prisma = {
        queueItemAttachment: { findFirst: async () => ({ id: 'a', attachmentGroupId: 'g', storagePath: 'x', fileUrl: 'https://files/x', fileName: 'x' }) },
        requisition: { count: async () => own },
        procurementApprover: { count: async () => approver },
      };
      const redirect = jest.fn();
      await new QueueAttachmentsService(prisma as never).download(user(role), 'a', { redirect } as never).catch(() => undefined);
      return redirect.mock.calls.length === 1;
    };
    it('requesters: own requisitions only, unless they are an assigned approver', async () => {
      expect(await run(REQUESTER, 0, 0)).toBe(false);
      expect(await run(REQUESTER, 1, 0)).toBe(true);
      expect(await run(REQUESTER, 0, 1)).toBe(true);
    });
    it('posters and procurement are not limited', async () => {
      expect(await run(POSTER, 0, 0)).toBe(true);
      expect(await run(PROCUREMENT, 0, 0)).toBe(true);
    });
  });

  it('gives posters the ready-to-send amount and nothing else', async () => {
    const balance = { payoutProvider: 'monnify', providerBalance: null, balance: 900, readyToSend: 500, clearing: 400 };
    const controller = new WalletController({ getDisplayBalance: async () => balance } as never);
    expect(await controller.getBalance(user(POSTER))).toEqual({ readyToSend: 500 });
    expect(await controller.getBalance(user(APPROVER))).toEqual(balance);
  });

  it('limits the activity feed to what the role can open', async () => {
    const whereFor = async (role: Role) => {
      const auditLog = { findMany: jest.fn(async (_: any) => []) };
      const prisma = { auditLog, requisition: { findMany: async () => [{ id: 'r1' }] }, user: { findMany: async () => [] } };
      await new ActivityService(prisma as never, {} as never, { disabledInAppEvents: async () => new Set() } as never).feed(user(role));
      return JSON.stringify(auditLog.findMany.mock.calls[0][0].where);
    };
    expect(await whereFor(APPROVER)).toBe('{"workspaceId":"w"}');
    expect(await whereFor(REQUESTER)).toBe('{"workspaceId":"w","OR":[{"userId":"me"},{"entityType":"requisition","entityId":{"in":["r1"]}}]}');
    expect(await whereFor(POSTER)).toMatch(/batch\./);
    expect(await whereFor(POSTER)).not.toMatch(/wallet|budget/);
    expect(await whereFor(PROCUREMENT)).toMatch(/batch\./);
  });
});
