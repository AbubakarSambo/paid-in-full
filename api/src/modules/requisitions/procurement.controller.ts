import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsArray, IsIn, IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';
import { Capability, CurrentUser, CurrentUserData, RequireCapability } from '../../common';
import { ProcurementService } from './procurement.service';

class ApproveDto {
  @IsString()
  role!: string;
}

class SetApproverDto {
  @IsArray()
  @IsString({ each: true })
  roles!: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  backupRoles?: string[];
}

class SignReceiptDto {
  @IsOptional()
  @IsIn(['goods', 'work'])
  kind?: 'goods' | 'work';

  @IsOptional()
  @IsNumber()
  receivedQty?: number;

  @IsOptional()
  @IsIn(['complete', 'partial', 'issues'])
  condition?: 'complete' | 'partial' | 'issues';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

/** Standard procurement: role-based approvals, approver assignment and goods/work receipts. */
@ApiTags('Requisitions')
@ApiBearerAuth()
@Controller('procurement')
export class ProcurementController {
  constructor(private readonly procurement: ProcurementService) {}

  @Get('overview')
  @RequireCapability(Capability.VIEW)
  overview(@CurrentUser() user: CurrentUserData) {
    return this.procurement.overview(user);
  }

  @Put('approvers/:userId')
  @RequireCapability(Capability.ADMIN)
  setApprover(@CurrentUser() user: CurrentUserData, @Param('userId', ParseUUIDPipe) userId: string, @Body() dto: SetApproverDto) {
    return this.procurement.setApprover(user, userId, dto.roles, dto.backupRoles ?? []);
  }

  @Post('requisitions/:id/approve')
  @RequireCapability(Capability.VIEW)
  approve(@CurrentUser() user: CurrentUserData, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveDto) {
    return this.procurement.approve(user, id, dto.role);
  }

  @Get('receipts/summary')
  @RequireCapability(Capability.VIEW)
  summary(@CurrentUser() user: CurrentUserData) {
    return this.procurement.pendingSummary(user);
  }

  @Get('receipts')
  @RequireCapability(Capability.VIEW)
  receipts(@CurrentUser() user: CurrentUserData, @Query('filter') filter?: string, @Query('mine') mine?: string, @Query('limit') limit?: string) {
    const f = (['pending', 'overdue', 'received', 'all'] as const).find((x) => x === filter);
    return this.procurement.listReceipts(user, { filter: f, mine: mine === 'true', limit: Number(limit) || undefined });
  }

  @Post('receipts/:requisitionId/sign')
  @RequireCapability(Capability.VIEW)
  sign(@CurrentUser() user: CurrentUserData, @Param('requisitionId', ParseUUIDPipe) id: string, @Body() dto: SignReceiptDto) {
    return this.procurement.signReceipt(user, id, dto);
  }
}
