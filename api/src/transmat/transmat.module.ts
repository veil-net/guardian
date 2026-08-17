import { Module } from '@nestjs/common';
import { ConfluxModule } from '../conflux/conflux.module';
import { TransmatService } from './transmat.service';

/**
 * `transmat` — the authorization callout that admits conflux clients.
 *
 * No controller, and that is the point: it is reached over NATS rather than
 * over HTTP, by a server asking whether a connection should be allowed. The
 * only thing it needs from the rest of the API is a way to resolve a token,
 * which `ConfluxModule` exports.
 *
 * It starts only when a guardian bundle is present, and does not fail the boot
 * when the node is unreachable — a node outage should not take the control
 * plane with it.
 */
@Module({
  imports: [ConfluxModule],
  providers: [TransmatService],
})
export class TransmatModule {}
