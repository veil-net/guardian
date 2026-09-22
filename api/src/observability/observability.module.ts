import { Module } from '@nestjs/common';

import { ConfluxNodeModule } from '../conflux-node/conflux-node.module';
import { RealmModule } from '../realm/realm.module';
import { PrometheusClient } from './prometheus.client';
import { TelemetryController } from './telemetry.controller';
import { TelemetryService } from './telemetry.service';

/**
 * Reading what the fleet reports.
 *
 * Depends on nodes and realms and nothing depends on it, which is the right way
 * round: telemetry is a view over the tree rather than part of it, and a node
 * that cannot be commissioned because a metrics store is down would be a fleet
 * held hostage by a dashboard.
 */
@Module({
  imports: [ConfluxNodeModule, RealmModule],
  controllers: [TelemetryController],
  providers: [PrometheusClient, TelemetryService],
  exports: [TelemetryService],
})
export class ObservabilityModule {}
