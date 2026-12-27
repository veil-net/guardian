import { Module } from '@nestjs/common';

import { ObservabilityModule } from '../observability/observability.module';
import { DefenceController } from './defence.controller';
import { DefenceService } from './defence.service';

@Module({
  imports: [ObservabilityModule],
  controllers: [DefenceController],
  providers: [DefenceService],
})
export class DefenceModule {}
