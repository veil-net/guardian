import { Module } from '@nestjs/common';

import { RealmModule } from '../realm/realm.module';
import { FlowQueryService, QueryRate } from './flow-query.service';
import { FlowRecordsController } from './flow-records.controller';
import { FlowRecordsService } from './flow-records.service';

/**
 * The flow store: every observed flow record, kept for an agent to query.
 * Fed by the inventory's OTLP route (`OtlpController`), which imports this,
 * and queried through `FlowRecordsController`; its own table.
 */
@Module({
  imports: [RealmModule],
  controllers: [FlowRecordsController],
  providers: [FlowRecordsService, FlowQueryService, QueryRate],
  exports: [FlowRecordsService, FlowQueryService],
})
export class FlowRecordsModule {}
