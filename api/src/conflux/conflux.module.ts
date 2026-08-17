import { Module } from '@nestjs/common';
import { RealmModule } from '../realm/realm.module';
import { ConfluxController } from './conflux.controller';
import { ConfluxService } from './conflux.service';

/**
 * Confluxes — the addresses a realm has handed out.
 *
 * Imports `RealmModule` rather than reaching for the table itself: an address
 * comes out of a realm's range, and the lock that makes allocating one safe
 * belongs to the realm. The dependency runs one way, which is what keeps both
 * modules loadable on their own.
 *
 * Exports the service because the node module resolves a conflux before
 * enrolling a machine against it — a read, and the only other consumer.
 */
@Module({
  imports: [RealmModule],
  controllers: [ConfluxController],
  providers: [ConfluxService],
  exports: [ConfluxService],
})
export class ConfluxModule {}
