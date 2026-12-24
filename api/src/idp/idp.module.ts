import { Module } from '@nestjs/common';

import { ConfluxNodeModule } from '../conflux-node/conflux-node.module';
import { DataNodesModule } from '../data-nodes/data-nodes.module';
import { PoliciesModule } from '../policies/policies.module';
import { RealmControlModule } from '../realm-control/realm-control.module';
import { IdpController } from './idp.controller';
import { IdpEventsService } from './idp-events.service';
import { IdpInboundController } from './idp-inbound.controller';
import { IdpService } from './idp.service';
import { SiemExportService } from './siem-export.service';
import { WorkloadIdentityService } from './workload-identity.service';

@Module({
  imports: [
    ConfluxNodeModule,
    RealmControlModule,
    PoliciesModule,
    DataNodesModule,
  ],
  controllers: [IdpController, IdpInboundController],
  providers: [
    IdpService,
    IdpEventsService,
    SiemExportService,
    WorkloadIdentityService,
  ],
  exports: [IdpService, SiemExportService],
})
export class IdpModule {}
