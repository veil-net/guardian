import { Module } from '@nestjs/common';

import { AnchorBinary } from '../anchor/anchor.binary';
import { AnchorClient } from '../anchor/anchor.client';
import { ANCHOR_CONFIG, type AnchorConfig } from '../anchor/anchor.config';
import { ConfluxNodeModule } from '../conflux-node/conflux-node.module';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { GuardianModule } from '../guardian/guardian.module';
import { GuardianService } from '../guardian/guardian.service';
import { ObservabilityModule } from '../observability/observability.module';
import { RealmControlModule } from '../realm-control/realm-control.module';
import { RealmModule } from '../realm/realm.module';
import { RealmService } from '../realm/realm.service';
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
import { DataS3Controller } from './data-s3.controller';
import {
  createDefaultS3BridgeFactory,
  DATA_S3_BRIDGE_FACTORY,
  DataS3Service,
} from './data-s3.service';

@Module({
  imports: [
    DataAuditModule,
    ObservabilityModule,
    RealmControlModule,
    RealmModule,
    ConfluxNodeModule,
    GuardianModule,
  ],
  controllers: [
    AllRealmsDataController,
    DataNodesController,
    AllRealmsDataAuditController,
    DataAuditController,
    DataS3Controller,
  ],
  providers: [
    DataNodesService,
    DataS3Service,
    {
      provide: DATA_S3_BRIDGE_FACTORY,
      inject: [
        ANCHOR_CONFIG,
        AnchorBinary,
        AnchorClient,
        RealmService,
        ConfluxNodeService,
        GuardianService,
      ],
      useFactory: (
        baseConfig: AnchorConfig,
        binary: AnchorBinary,
        anchorClient: AnchorClient,
        realms: RealmService,
        confluxNodes: ConfluxNodeService,
        guardian: GuardianService,
      ) =>
        createDefaultS3BridgeFactory({
          baseConfig,
          binary,
          anchorClient,
          realms,
          confluxNodes,
          guardian,
        }),
    },
  ],
  exports: [DataNodesService, DataAuditModule],
})
export class DataNodesModule {}
