import { Global, Module } from '@nestjs/common';
import { NuvionService } from './nuvion.service';

@Global()
@Module({
  providers: [NuvionService],
  exports: [NuvionService],
})
export class NuvionModule {}
