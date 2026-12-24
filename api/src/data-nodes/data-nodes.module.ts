import { Module } from '@nestjs/common';

import { ObservabilityModule } from '../observability/observability.module';
import { RealmControlModule } from '../realm-control/realm-control.module';
import {
  AllRealmsDataAuditController,
  DataAuditController,
} from './data-audit.controller';
import { DataAuditModule } from './data-audit.module';
import {
  AllRealmsDataController,
  DataNodesController,
} from './data-nodes.controller';
import { DataNodesService } from './data-nodes.service';

@Module({
  imports: [DataAuditModule, ObservabilityModule, RealmControlModule],
  controllers: [
    AllRealmsDataController,
    DataNodesController,
    AllRealmsDataAuditController,
    DataAuditController,
  ],
  providers: [DataNodesService],
  exports: [DataNodesService, DataAuditModule],
})
export class DataNodesModule {}
