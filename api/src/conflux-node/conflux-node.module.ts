import { Module } from '@nestjs/common';

import { AccountsModule } from '../accounts/accounts.module';
import { RealmModule } from '../realm/realm.module';
import { CollectorCredentials } from './conflux-node.collector';
import { ConfluxNodeController } from './conflux-node.controller';
import { ManifestLinks } from './conflux-node.links';
import { ConfluxNodeMachineController } from './conflux-node.machine.controller';
import { ConfluxNodeRenewalsController } from './conflux-node.renewals.controller';
import { ConfluxNodeService } from './conflux-node.service';

@Module({
  // Accounts, to check that a node's new owner is an enabled person.
  imports: [RealmModule, AccountsModule],
  controllers: [
    ConfluxNodeController,
    ConfluxNodeRenewalsController,
    ConfluxNodeMachineController,
  ],
  providers: [ConfluxNodeService, CollectorCredentials, ManifestLinks],
  exports: [ConfluxNodeService],
})
export class ConfluxNodeModule {}
