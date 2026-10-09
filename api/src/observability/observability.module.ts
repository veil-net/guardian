import { Module } from '@nestjs/common';

import { ConfluxNodeModule } from '../conflux-node/conflux-node.module';
import { GuardianModule } from '../guardian/guardian.module';
import { RealmModule } from '../realm/realm.module';
import { InBandTelemetry } from './in-band.telemetry';
import { ObserverService } from './observer.service';
import { PrometheusClient } from './prometheus.client';
import { TelemetryController } from './telemetry.controller';
import { TelemetryService } from './telemetry.service';

@Module({
  imports: [ConfluxNodeModule, RealmModule, GuardianModule],
  controllers: [TelemetryController],
  providers: [
    PrometheusClient,
    TelemetryService,
    ObserverService,
    InBandTelemetry,
  ],
  exports: [TelemetryService],
})
export class ObservabilityModule {}
