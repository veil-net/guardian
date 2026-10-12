import { Module } from '@nestjs/common';

import { ConfluxNodeModule } from '../conflux-node/conflux-node.module';
import { GuardianModule } from '../guardian/guardian.module';
import { RealmModule } from '../realm/realm.module';
import { FlowsService } from './flows.service';
import { InBandTelemetry } from './in-band.telemetry';
import { NodeMetricsService } from './node-metrics.service';
import { NodeTelemetryController } from './node-telemetry.controller';
import { AdminNodeService } from './admin-node.service';
import { PrometheusClient } from './prometheus.client';
import { TelemetryController } from './telemetry.controller';
import { TelemetryService } from './telemetry.service';

@Module({
  imports: [ConfluxNodeModule, RealmModule, GuardianModule],
  controllers: [TelemetryController, NodeTelemetryController],
  providers: [
    PrometheusClient,
    TelemetryService,
    AdminNodeService,
    InBandTelemetry,
    NodeMetricsService,
    FlowsService,
  ],
  exports: [TelemetryService, AdminNodeService],
})
export class ObservabilityModule {}
