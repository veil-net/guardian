import { Module } from '@nestjs/common';
import { GuardianController } from './guardian.controller';

/**
 * This deployment's own VeilNet node — what it is enrolled as.
 *
 * One read-only route over configuration the guardian credential carries, so there
 * is no service: everything it reports is resolved at boot and nothing here
 * decides anything. It exists as a module because "what is this node" is a
 * question of its own, and the answer is where every other VeilNet failure
 * eventually points.
 */
@Module({
  controllers: [GuardianController],
})
export class GuardianModule {}
