import { Module } from '@nestjs/common';

import { RealmChainVerifier } from './realm.chain';
import { RealmController } from './realm.controller';
import { RealmService } from './realm.service';

@Module({
  controllers: [RealmController],
  providers: [RealmService, RealmChainVerifier],
  exports: [RealmService],
})
export class RealmModule {}
