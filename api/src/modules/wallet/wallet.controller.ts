import { Body, Controller, Delete, Get, Patch, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Capability, CurrentUser, CurrentUserData, PaginationDto, RequireCapability } from '../../common';
import { PermissionSubject, canSeeCompany } from '../../common/permissions';
import { isOwnWallet } from '../nuvion/payout-provider';
import { LinkReservedAccountDto, SetPayoutProviderDto, ConnectNuvionDto, ConnectMonnifyDto, ProvisionReservedAccountDto, RenameReservedAccountDto, TopUpDto, WalletLedgerQueryDto } from './dto';
import { WalletService } from './wallet.service';

@ApiTags('Wallet')
@ApiBearerAuth()
@Controller('wallet')
export class WalletController {
  constructor(private readonly walletService: WalletService) {}

  @Get()
  @RequireCapability(Capability.SEE_COMPANY)
  @ApiOperation({ summary: 'Wallet health: balance, ready to send vs clearing, health status, 24h inflows, account' })
  summary(@CurrentUser('workspaceId') workspaceId: string) {
    return this.walletService.getSummary(workspaceId);
  }

  @Get('balance')
  @RequireCapability(Capability.SEE_BALANCE)
  async getBalance(@CurrentUser() user: PermissionSubject & { workspaceId: string }) {
    const balance = await this.walletService.getDisplayBalance(user.workspaceId);
    if (canSeeCompany(user)) return balance;
    // Amount only. Null when the company's own wallet can't be read, so it isn't shown as zero.
    const unreadable = isOwnWallet(balance.payoutProvider) && balance.providerBalance === null;
    return { readyToSend: unreadable ? null : balance.readyToSend };
  }

  @Get('providers')
  @RequireCapability(Capability.SUPER_ADMIN)
  @ApiOperation({ summary: 'Super admin: which wallet this company pays from, and both balances' })
  payoutWallets(@CurrentUser('workspaceId') workspaceId: string) {
    return this.walletService.getPayoutWallets(workspaceId);
  }

  @Post('provider')
  @RequireCapability(Capability.SUPER_ADMIN)
  @ApiOperation({ summary: 'Super admin: switch the wallet this company pays from' })
  setPayoutProvider(@CurrentUser() user: CurrentUserData, @Body() dto: SetPayoutProviderDto) {
    return this.walletService.setPayoutProvider(user.workspaceId, user, dto.provider);
  }

  @Post('nuvion-key')
  @RequireCapability(Capability.SUPER_ADMIN)
  @ApiOperation({ summary: "Super admin: save this company's Nuvion API key and turn on payment updates" })
  connectNuvion(@CurrentUser() user: CurrentUserData, @Body() dto: ConnectNuvionDto, @Req() req: Request) {
    const host = req.get('x-forwarded-host') ?? req.get('host');
    const base = process.env.NUVION_WEBHOOK_BASE_URL?.replace(/\/$/, '') || `https://${host}`;
    return this.walletService.connectNuvion(user.workspaceId, user, dto, base);
  }

  @Delete('nuvion-key')
  @RequireCapability(Capability.SUPER_ADMIN)
  disconnectNuvion(@CurrentUser() user: CurrentUserData) {
    return this.walletService.disconnectNuvion(user.workspaceId, user);
  }

  @Post('monnify-keys')
  @RequireCapability(Capability.SUPER_ADMIN)
  @ApiOperation({ summary: "Super admin: save the keys of this company's own Monnify account" })
  connectMonnify(@CurrentUser() user: CurrentUserData, @Body() dto: ConnectMonnifyDto) {
    return this.walletService.connectMonnify(user.workspaceId, user, dto);
  }

  @Delete('monnify-keys')
  @RequireCapability(Capability.SUPER_ADMIN)
  disconnectMonnify(@CurrentUser() user: CurrentUserData) {
    return this.walletService.disconnectMonnify(user.workspaceId, user);
  }

  @Get('ledger')
  @RequireCapability(Capability.SEE_COMPANY)
  listLedger(@CurrentUser('workspaceId') workspaceId: string, @Query() filter: WalletLedgerQueryDto) {
    return this.walletService.listLedger(workspaceId, filter);
  }

  @Get('topups')
  @RequireCapability(Capability.SEE_COMPANY)
  @ApiOperation({ summary: 'Top-up history (payer, reference, amount, source)' })
  listTopups(@CurrentUser('workspaceId') workspaceId: string, @Query() pagination: PaginationDto) {
    return this.walletService.listTopups(workspaceId, pagination);
  }

  @Post('topups/reconcile')
  @RequireCapability(Capability.PAY)
  @ApiOperation({ summary: 'Back-fill missed top-up webhooks from recent Monnify transactions' })
  reconcileTopups(@CurrentUser() user: CurrentUserData) {
    return this.walletService.reconcileTopups(user.workspaceId, user);
  }

  @Post('topup')
  @RequireCapability(Capability.PAY)
  topUp(@CurrentUser('workspaceId') workspaceId: string, @Body() dto: TopUpDto) {
    return this.walletService.topUp(workspaceId, dto);
  }

  @Post('account/provision')
  @RequireCapability(Capability.ADMIN)
  provision(@CurrentUser() user: CurrentUserData, @Body() dto: ProvisionReservedAccountDto) {
    return this.walletService.provisionAccount(user.workspaceId, user, dto);
  }

  @Post('account/link')
  @RequireCapability(Capability.ADMIN)
  link(@CurrentUser() user: CurrentUserData, @Body() dto: LinkReservedAccountDto) {
    return this.walletService.linkAccount(user.workspaceId, user, dto);
  }

  @Patch('account')
  @RequireCapability(Capability.ADMIN)
  rename(@CurrentUser() user: CurrentUserData, @Body() dto: RenameReservedAccountDto) {
    return this.walletService.renameAccount(user.workspaceId, user, dto);
  }

  @Delete('account')
  @RequireCapability(Capability.ADMIN)
  unlink(@CurrentUser() user: CurrentUserData) {
    return this.walletService.unlinkAccount(user.workspaceId, user);
  }
}
