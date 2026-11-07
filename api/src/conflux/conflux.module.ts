import { Module } from '@nestjs/common';

import { GuardianModule } from '../guardian/guardian.module';
import { RealmModule } from '../realm/realm.module';
import { ConfluxController } from './conflux.controller';
import { ConfluxPin } from './conflux.pin';
import { ConfluxService } from './conflux.service';
import { ConfluxUpdater } from './conflux.updater';

/**
 * What this guardian hands out, and runs: the live conflux release, the proof of
 * its pin, and what keeps it the newest.
 *
 * The release itself, and which `anchord` the daemons run out of it, is
 * `AnchorBinary`'s, in the global `AnchorModule`: the signer needs it decided
 * before its first spawn, which is before anything here exists. The pin is proven
 * beneath this guardian's realm, so the realm and the ingested credential come in.
 */
@Module({
  imports: [RealmModule, GuardianModule],
  controllers: [ConfluxController],
  providers: [ConfluxPin, ConfluxService, ConfluxUpdater],
  exports: [ConfluxService],
})
export class ConfluxModule {}
