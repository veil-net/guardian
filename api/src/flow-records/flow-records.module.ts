import { Module } from '@nestjs/common';

import { FlowRecordsService } from './flow-records.service';

/**
 * The flow store: every observed flow record, kept for an agent to query.
 * Fed by the inventory's OTLP route (`OtlpController`), which imports this;
 * its own table, and it depends on nothing but the database.
 */
@Module({
  providers: [FlowRecordsService],
  exports: [FlowRecordsService],
})
export class FlowRecordsModule {}
