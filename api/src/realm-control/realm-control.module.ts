import { Module } from '@nestjs/common';

import { ConfluxNodeModule } from '../conflux-node/conflux-node.module';
import { ObservabilityModule } from '../observability/observability.module';
import { RealmModule } from '../realm/realm.module';
import { ControlEventsService } from './control-events.service';
import { RealmControlController } from './realm-control.controller';
import { RealmControlService } from './realm-control.service';

@Module({
  imports: [RealmModule, ConfluxNodeModule, ObservabilityModule],
  controllers: [RealmControlController],
  providers: [ControlEventsService, RealmControlService],
  exports: [RealmControlService],
})
export class RealmControlModule {}
