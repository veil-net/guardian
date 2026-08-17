import { Module } from '@nestjs/common';
import { RealmModule } from '../realm/realm.module';
import { ConfluxController } from './conflux.controller';
import { ConfluxService } from './conflux.service';

/**
 * Confluxes — the clients of this guardian's fabric.
 *
 * Imports `RealmModule` rather than reaching for the table itself: a conflux's
 * address comes out of a realm's range, and the lock that makes allocating one
 * safe belongs to the realm. The dependency runs one way, which is what keeps
 * both modules loadable on their own.
 *
 * Exports the service because the auth callout resolves tokens through it. That
 * is the only other consumer, and it is a read.
 */
@Module({
  imports: [RealmModule],
  controllers: [ConfluxController],
  providers: [ConfluxService],
  exports: [ConfluxService],
})
export class ConfluxModule {}
