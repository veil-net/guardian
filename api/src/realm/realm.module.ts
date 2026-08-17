import { Module } from '@nestjs/common';
import { RealmController } from './realm.controller';
import { RealmService } from './realm.service';

/**
 * Realms — the virtual networks a deployment is divided into.
 *
 * Owns nothing but the realm table. Confluxes live in their own module and
 * reach this one for the two things only a realm can answer: whether it is
 * still open for enrolment, and the lock that makes address allocation safe.
 * The dependency runs one way, which is why it can.
 */
@Module({
  controllers: [RealmController],
  providers: [RealmService],
  exports: [RealmService],
})
export class RealmModule {}
