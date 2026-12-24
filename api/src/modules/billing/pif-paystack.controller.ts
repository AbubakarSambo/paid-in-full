import { Body, Controller, Delete, Get, Headers, HttpCode, Patch, Post, RawBodyRequest, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsString, MaxLength, MinLength } from 'class-validator';
import { Request } from 'express';
import { PifPaystackService } from './pif-paystack.service';
import { CurrentUser, CurrentUserData, Public, Capability, RequireCapability } from '../../common';

class CheckoutDto {
  @IsBoolean()
  autoRenew: boolean;
}

class VerifyDto {
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  reference: string;
}

class AutoRenewDto {
  @IsBoolean()
  enabled: boolean;
}

// Under /billing/ so a read-only workspace can still pay (see SubscriptionReadOnlyGuard).
@ApiTags('Billing')
@Controller('billing')
export class PifPaystackController {
  constructor(private readonly paystack: PifPaystackService) {}

  @ApiBearerAuth()
  @RequireCapability(Capability.VIEW)
  @Get('pif-subscription/card')
  @ApiOperation({ summary: 'Card payment options for your Paid in Full fee' })
  status(@CurrentUser() user: CurrentUserData) {
    return this.paystack.status(user.workspaceId);
  }

  @ApiBearerAuth()
  @RequireCapability(Capability.ADMIN)
  @Post('pif-subscription/checkout')
  @ApiOperation({ summary: 'Start a Paystack payment for one month' })
  checkout(@CurrentUser() user: CurrentUserData, @Body() dto: CheckoutDto) {
    return this.paystack.checkout(user.workspaceId, user.email, dto.autoRenew);
  }

  @ApiBearerAuth()
  @RequireCapability(Capability.ADMIN)
  @Post('pif-subscription/verify')
  @HttpCode(200)
  verify(@CurrentUser() user: CurrentUserData, @Body() dto: VerifyDto) {
    return this.paystack.verify(user.workspaceId, dto.reference);
  }

  @ApiBearerAuth()
  @RequireCapability(Capability.ADMIN)
  @Patch('pif-subscription/card')
  setAutoRenew(@CurrentUser() user: CurrentUserData, @Body() dto: AutoRenewDto) {
    return this.paystack.setAutoRenew(user.workspaceId, dto.enabled);
  }

  @ApiBearerAuth()
  @RequireCapability(Capability.ADMIN)
  @Delete('pif-subscription/card')
  removeCard(@CurrentUser() user: CurrentUserData) {
    return this.paystack.removeCard(user.workspaceId);
  }

  @Public()
  @Post('paystack/webhook')
  @HttpCode(200)
  @ApiOperation({ summary: 'Paystack webhook (signature checked)' })
  webhook(@Req() req: RawBodyRequest<Request>, @Headers('x-paystack-signature') signature: string) {
    return this.paystack.handleWebhook(req.rawBody, signature);
  }
}
