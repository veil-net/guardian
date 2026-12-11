import { Module } from '@nestjs/common';

import { RealmModule } from '../realm/realm.module';
import { GuardianChecklistService } from './guardian-checklist.service';
import { GuardianController } from './guardian.controller';
import { GuardianScheduler } from './guardian.scheduler';
import { GuardianService } from './guardian.service';

@Module({
  imports: [RealmModule],
  controllers: [GuardianController],
  providers: [GuardianService, GuardianScheduler, GuardianChecklistService],
  exports: [GuardianService],
})
export class GuardianModule {}
