import { Controller, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Request } from 'express';
import { Public } from '../../common';
import { NuvionWebhookService } from './nuvion-webhook.service';

@ApiTags('Nuvion')
@Controller('nuvion')
export class NuvionWebhookController {
  constructor(private readonly webhooks: NuvionWebhookService) {}

  // A large batch sends many events at once, and Nuvion switches a webhook off after three failures.
  @Post('webhook/:workspaceId')
  @Public()
  @SkipThrottle({ global: true })
  @HttpCode(200)
  @ApiOperation({ summary: 'Nuvion payment events (HMAC-SHA256 signature required)' })
  receive(
    @Param('workspaceId') workspaceId: string,
    @Headers('x-nuvion-event-timestamp') timestamp: string | undefined,
    @Headers('x-nuvion-event-signature') signature: string | undefined,
    @Req() req: Request,
  ) {
    return this.webhooks.receive(workspaceId, (req as any).rawBody?.toString() ?? '', timestamp, signature);
  }
}
