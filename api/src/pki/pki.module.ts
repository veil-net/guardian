import { join } from 'node:path';

import { Module } from '@nestjs/common';

import { AnchorBinary } from '../anchor/anchor.binary';
import { HOST_BUILD } from '../conflux/conflux.release';
import { PkiController } from './pki.controller';
import { EndpointsService } from './pki.endpoints';
import { PkiPublicController } from './pki.public.controller';
import { PkiService } from './pki.service';
import { CertTool } from './pki.tool';

/**
 * Certificate management, on `conflux cert`: authorities, certificates, their
 * lists, and the TLS endpoints this guardian probes. Its own tables, and nothing
 * depends on it.
 *
 * The conflux it runs is the live release's linux build, the one this API's
 * `anchord` came out of, asked for at every command so an update reaches the
 * next one; with no channel (`start:dev`, the specs), `CONFLUX_BIN`.
 */
@Module({
  controllers: [PkiController, PkiPublicController],
  providers: [
    {
      provide: CertTool,
      inject: [AnchorBinary],
      useFactory: (binary: AnchorBinary) =>
        new CertTool(() => {
          const live = binary.live;
          if (live) return join(live.dir, HOST_BUILD);
          return process.env.CONFLUX_BIN || null;
        }),
    },
    EndpointsService,
    PkiService,
  ],
  exports: [EndpointsService, PkiService],
})
export class PkiModule {}
