import { Module } from '@nestjs/common';

import { DefenceController } from './defence.controller';
import { DefenceService } from './defence.service';

@Module({
  controllers: [DefenceController],
  providers: [DefenceService],
})
export class DefenceModule {}
