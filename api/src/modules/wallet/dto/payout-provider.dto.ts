import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import { PAYOUT_PROVIDERS, PayoutProvider } from '../../nuvion/payout-provider';

export class SetPayoutProviderDto {
  @IsIn(PAYOUT_PROVIDERS)
  provider: PayoutProvider;
}

export class ConnectNuvionDto {
  @IsString()
  @Length(8, 500)
  apiKey: string;

  /** Only needed when the Nuvion entity has more than one active NGN account. */
  @IsOptional()
  @IsString()
  @Length(1, 100)
  accountId?: string;
}
