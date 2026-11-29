import { Module } from '@nestjs/common';
import { QueueModule } from '../queue/queue.module';
import { RequisitionsService } from './requisitions.service';
import { RequisitionsController } from './requisitions.controller';
import { ProcurementService } from './procurement.service';
import { ProcurementController } from './procurement.controller';

@Module({
  imports: [QueueModule],
  controllers: [RequisitionsController, ProcurementController],
  providers: [RequisitionsService, ProcurementService],
  exports: [RequisitionsService, ProcurementService],
})
export class RequisitionsModule {}
