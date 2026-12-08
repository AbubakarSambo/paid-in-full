import { IsIn } from 'class-validator';
import { PAYOUT_PROVIDERS, PayoutProvider } from '../../nuvion/payout-provider';

export class SetPayoutProviderDto {
  @IsIn(PAYOUT_PROVIDERS)
  provider: PayoutProvider;
}
