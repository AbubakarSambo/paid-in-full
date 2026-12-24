import { Module } from '@nestjs/common';
import { BillingPlansController } from './billing-plans.controller';
import { BillingPlansService } from './billing-plans.service';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { CustomerSubscriptionsController, PublicMandatesController } from './customer-subscriptions.controller';
import { InvoicesModule } from '../invoices/invoices.module';
import { CustomerSubscriptionsService } from './customer-subscriptions.service';
import { MonnifyModule } from '../monnify/monnify.module';
import { PifPaystackController } from './pif-paystack.controller';
import { PifPaystackService } from './pif-paystack.service';

@Module({
  imports: [MonnifyModule, InvoicesModule],
  controllers: [BillingPlansController, BillingController, PifPaystackController, CustomerSubscriptionsController, PublicMandatesController],
  providers: [BillingPlansService, BillingService, PifPaystackService, CustomerSubscriptionsService],
  exports: [BillingService, BillingPlansService, CustomerSubscriptionsService],
})
export class BillingModule {}
