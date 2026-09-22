import { Module } from '@nestjs/common';

import { RealmModule } from '../realm/realm.module';
import { CollectorCredentials } from './conflux-node.collector';
import { ConfluxNodeController } from './conflux-node.controller';
import { ConfluxNodeMachineController } from './conflux-node.machine.controller';
import { ConfluxNodeService } from './conflux-node.service';

@Module({
  imports: [RealmModule],
  controllers: [ConfluxNodeController, ConfluxNodeMachineController],
  providers: [ConfluxNodeService, CollectorCredentials],
  exports: [ConfluxNodeService],
})
export class ConfluxNodeModule {}
