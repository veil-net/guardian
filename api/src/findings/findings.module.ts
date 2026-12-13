import { Module } from '@nestjs/common';

import { RealmModule } from '../realm/realm.module';
import { FindingsController } from './findings.controller';
import { FindingsService } from './findings.service';

/**
 * Findings: an agent's conclusions from the flow store, with their evidence,
 * suggested steps and timeline. Its own three tables (`findings`,
 * `finding_evidence`, `finding_events`).
 */
@Module({
  imports: [RealmModule],
  controllers: [FindingsController],
  providers: [FindingsService],
  exports: [FindingsService],
})
export class FindingsModule {}
