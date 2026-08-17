import { Module } from '@nestjs/common';
import { ConfluxModule } from '../conflux/conflux.module';
import { RealmModule } from '../realm/realm.module';
import { ConfluxNodeController } from './conflux-node.controller';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * Conflux nodes — the machines holding an address.
 *
 * Its own module rather than a corner of the conflux one, because it owns a
 * different thing: a conflux is an address and a node is a credential, and the
 * two are created, revoked and audited independently. The dependency runs one
 * way — a node needs its conflux and its realm to build a credential, and neither
 * needs a node.
 *
 * Exports the service because the auth callout resolves tokens through it.
 */
@Module({
  imports: [ConfluxModule, RealmModule],
  controllers: [ConfluxNodeController],
  providers: [ConfluxNodeService],
  exports: [ConfluxNodeService],
})
export class ConfluxNodeModule {}
