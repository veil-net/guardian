import { Module } from '@nestjs/common';

import { RealmChainVerifier } from './realm.chain';
import { RealmController } from './realm.controller';
import { RealmService } from './realm.service';

@Module({
  controllers: [RealmController],
  providers: [RealmService, RealmChainVerifier],
  // The verifier too: ConfluxModule proves a conflux release's pin with it.
  exports: [RealmService, RealmChainVerifier],
})
export class RealmModule {}
