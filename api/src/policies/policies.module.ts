import { Module } from '@nestjs/common';

import { ObservabilityModule } from '../observability/observability.module';
import { RealmControlModule } from '../realm-control/realm-control.module';
import { PoliciesController } from './policies.controller';
import { PoliciesService } from './policies.service';

@Module({
  imports: [ObservabilityModule, RealmControlModule],
  controllers: [PoliciesController],
  providers: [PoliciesService],
  exports: [PoliciesService],
})
export class PoliciesModule {}
