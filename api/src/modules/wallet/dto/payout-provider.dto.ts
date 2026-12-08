import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
import { PAYOUT_PROVIDERS, PayoutProvider } from '../../nuvion/payout-provider';

export class SetPayoutProviderDto {
  @IsIn(PAYOUT_PROVIDERS)
  provider: PayoutProvider;
}

export class ConnectNuvionDto {
  @IsString()
  @Length(8, 500)
  // A key goes into an HTTP header, so a stray dash, dot or space from copying cannot be sent.
  @Matches(/^\s*[!-~]+\s*$/, { message: 'That does not look like an API key. Copy it again, with nothing else around it.' })
  apiKey: string;

  /** Only needed when the Nuvion entity has more than one active NGN account. */
  @IsOptional()
  @IsString()
  @Length(1, 100)
  accountId?: string;
}
