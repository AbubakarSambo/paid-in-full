import { SheetsModule } from '../sheets/sheets.module';
import { Module } from '@nestjs/common';
import { BatchesService } from './batches.service';
import { BatchesController } from './batches.controller';
import { DisbursementService } from './disbursement.service';
import { ReceiptsService } from './receipts.service';
import { WalletModule } from '../wallet/wallet.module';
import { MonnifyModule } from '../monnify/monnify.module';
import { NuvionWebhookController } from '../nuvion/nuvion-webhook.controller';
import { NuvionWebhookService } from '../nuvion/nuvion-webhook.service';

@Module({
  imports: [WalletModule, MonnifyModule, SheetsModule],
  controllers: [BatchesController, NuvionWebhookController],
  providers: [BatchesService, DisbursementService, ReceiptsService, NuvionWebhookService],
  exports: [BatchesService, DisbursementService, ReceiptsService],
})
export class BatchesModule {}
