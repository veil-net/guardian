import { Module } from '@nestjs/common';

import { ObservabilityModule } from '../observability/observability.module';
import { RealmModule } from '../realm/realm.module';
import { ControlEventsService } from './control-events.service';
import { RealmControlController } from './realm-control.controller';

@Module({
  imports: [RealmModule, ObservabilityModule],
  controllers: [RealmControlController],
  providers: [ControlEventsService],
})
export class RealmControlModule {}
