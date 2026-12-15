import { Module } from '@nestjs/common';
import { SuperAdminController } from './super-admin.controller';
import { SuperAdminService } from './super-admin.service';
import { InsightsService } from './insights.service';
import { UsersModule } from '../users/users.module';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';

@Module({
  imports: [UsersModule, AuthModule, BillingModule],
  controllers: [SuperAdminController],
  providers: [SuperAdminService, InsightsService],
})
export class SuperAdminModule {}
