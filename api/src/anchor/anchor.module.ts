import { Global, Module } from '@nestjs/common';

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
 */
@Global()
@Module({
  providers: [
    { provide: ANCHOR_CONFIG, useFactory: () => loadAnchorConfig() },
    {
      provide: AnchorDaemon,
      inject: [ANCHOR_CONFIG],
      // Started as it is made, so the spawn and its wait for a socket run while
      // DatabaseModule migrates rather than after it: Nest runs the modules'
      // onModuleInit one after another. onModuleInit awaits the same start
      // (it is memoised), so a daemon that fails still fails the boot.
      useFactory: (config: AnchorConfig) => {
        const daemon = new AnchorDaemon(config);
        daemon.ensureStarted().catch(() => undefined);
        return daemon;
      },
    },
    AnchorClient,
  ],
  // The config too: each admin node's daemon is derived from it (see
  // `adminNodeDaemonConfig`).
  exports: [AnchorClient, AnchorDaemon, ANCHOR_CONFIG],
})
export class AnchorModule {}
