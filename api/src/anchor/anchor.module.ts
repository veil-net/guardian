import { Global, Module } from '@nestjs/common';

import { AnchorBinary } from './anchor.binary';
import { AnchorClient } from './anchor.client';
import {
  ANCHOR_CONFIG,
  loadAnchorConfig,
  type AnchorConfig,
} from './anchor.config';
import { AnchorDaemon } from './anchor.daemon';

/**
 * The daemon, the channel, and the configuration behind both.
 *
 * `@Global` because three modules sign with it — realms, sub-realms and nodes —
 * and threading one provider through every module that mints something is a
 * chain of imports that says nothing. It is the same argument `DatabaseModule`
 * already makes here.
 *
 * `AnchorBinary` first: which `anchord` the daemons run — the live conflux
 * release's — is decided before the first spawn, and a release kept from an
 * earlier run has to be vouched for by GitHub first.
 */
@Global()
@Module({
  providers: [
    { provide: ANCHOR_CONFIG, useFactory: () => loadAnchorConfig() },
    {
      provide: AnchorBinary,
      inject: [ANCHOR_CONFIG],
      useFactory: (config: AnchorConfig) => AnchorBinary.resolve(config),
    },
    {
      provide: AnchorDaemon,
      inject: [ANCHOR_CONFIG, AnchorBinary],
      // Started as it is made, so the spawn and its wait for a socket run while
      // DatabaseModule migrates rather than after it: Nest runs the modules'
      // onModuleInit one after another. onModuleInit awaits the same start
      // (it is memoised), so a daemon that fails still fails the boot.
      useFactory: (config: AnchorConfig, binary: AnchorBinary) => {
        const daemon = new AnchorDaemon(config, binary);
        daemon.ensureStarted().catch(() => undefined);
        return daemon;
      },
    },
    AnchorClient,
  ],
  // The config and the binary too: each admin node's daemon is derived from
  // the one and runs the other's live release (see `adminNodeDaemonConfig`).
  exports: [AnchorClient, AnchorDaemon, AnchorBinary, ANCHOR_CONFIG],
})
export class AnchorModule {}
