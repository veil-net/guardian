import { Module } from '@nestjs/common';
import { TurnController } from './turn.controller';
import { TurnService } from './turn.service';

/**
 * STUN and TURN — the ICE servers a conflux uses to find its peers.
 *
 * Independent of everything else here: it mints credentials against a shared
 * secret and never speaks to coturn, to NATS, or to the database. That is why
 * it is its own module rather than a corner of another one — nothing it does
 * depends on a realm, a conflux, or an enrolment.
 */
@Module({
  controllers: [TurnController],
  providers: [TurnService],
  exports: [TurnService],
})
export class TurnModule {}
