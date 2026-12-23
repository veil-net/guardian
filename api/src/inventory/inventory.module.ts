import { Module } from '@nestjs/common';

import { ConfluxNodeModule } from '../conflux-node/conflux-node.module';
import { DataAuditModule } from '../data-nodes/data-audit.module';
import { FlowRecordsModule } from '../flow-records/flow-records.module';
import { PkiModule } from '../pki/pki.module';
import { RealmModule } from '../realm/realm.module';
import {
  AllRealmsInventoryController,
  InventoryController,
} from './inventory.controller';
import { AgentPlanService } from './agent-plan.service';
import { InventoryService } from './inventory.service';
import { OtlpController } from './otlp.controller';
import { OtlpTokenGuard } from './otlp.guard';
import { ReportService } from './report.service';

/**
 * The post-quantum inventory: the collector's observed flows in, through
 * `OtlpController`, and a realm's inventory out to auditors, through
 * `InventoryController`, with the readiness report, which reads guardian's
 * probed endpoints and issued certificates beside it (`PkiModule`, which
 * depends on nothing here). Each batch is kept whole in the flow store first
 * (`FlowRecordsModule`). Its tables are the inventory's rows and an AI
 * agent's plans and report sections (`AgentPlanService`); the evidence
 * module reads the inventory through `InventoryService`.
 */
@Module({
  imports: [
    ConfluxNodeModule,
    DataAuditModule,
    FlowRecordsModule,
    PkiModule,
    RealmModule,
  ],
  controllers: [
    OtlpController,
    InventoryController,
    AllRealmsInventoryController,
  ],
  providers: [
    AgentPlanService,
    InventoryService,
    OtlpTokenGuard,
    ReportService,
  ],
  exports: [InventoryService],
})
export class InventoryModule {}
