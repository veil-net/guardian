import { Module } from '@nestjs/common';

import { ObservabilityModule } from '../observability/observability.module';
import { RealmControlModule } from '../realm-control/realm-control.module';
import { JitController } from './jit.controller';
import { JitService } from './jit.service';
import { PoliciesController } from './policies.controller';
import { PoliciesService } from './policies.service';

@Module({
  imports: [ObservabilityModule, RealmControlModule],
  controllers: [PoliciesController, JitController],
  providers: [PoliciesService, JitService],
  exports: [PoliciesService, JitService],
})
export class PoliciesModule {}
