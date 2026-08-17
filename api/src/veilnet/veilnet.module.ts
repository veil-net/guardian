import { Module } from '@nestjs/common';
import { ConfluxService } from './conflux.service';
import { TransmatService } from './transmat.service';
import { TurnService } from './turn.service';
import { VeilnetController } from './veilnet.controller';
import { VEILNET_CONFIG, loadVeilnetConfig } from './veilnet.config';

/**
 * VeilNet: the local leaf node's authorization service, and the credentials
 * this guardian issues to its own conflux clients.
 *
 * The config provider is a factory rather than a constant so that a bundle that
 * exists but cannot be read fails the boot, not the first callout. A bundle
 * that is simply absent resolves to null and every consumer here handles it --
 * a Guardian that does not join VeilNet is a supported deployment.
 */
@Module({
  controllers: [VeilnetController],
  providers: [
    { provide: VEILNET_CONFIG, useFactory: () => loadVeilnetConfig() },
    ConfluxService,
    TurnService,
    // Starts only when a bundle is present, and does not fail the boot when the
    // node is unreachable: a node outage should not take the control plane with
    // it.
    TransmatService,
  ],
  exports: [VEILNET_CONFIG, ConfluxService],
})
export class VeilnetModule {}
